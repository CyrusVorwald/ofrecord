import { uuidv7 } from "@ofrecord/db/ids";
import { PortError } from "@ofrecord/ports";
import { LIST_EXPORTS_PER_MINUTE } from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { newestEventSequence } from "../events.ts";
import { limitListExports } from "../limiter.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type Person,
  untilWaiting,
} from "../testing/harness.ts";
import { claimKey, requestHash } from "./idempotency.ts";

it("hashes a request whatever its key order, with a Date as its instant", () => {
  const at = new Date(0);
  const hash = requestHash("op", { a: 1, b: { d: 3, c: 2 }, at });
  expect(requestHash("op", { b: { c: 2, d: 3 }, a: 1, at })).toBe(hash);
  expect(requestHash("op", { a: 1, b: { d: 3, c: 2 }, at: new Date(1) })).not.toBe(hash);
});

/** The stored answer commits with its effect (DECISIONS.md, Idempotency). */
describe.skipIf(!hasDatabase())("idempotency keys", () => {
  let h: Harness;
  let projectId: string;
  let n = 0;
  const fresh = (name: string) => `${name}-${Date.now()}-${++n}`;

  beforeAll(async () => {
    h = await createHarness();
    projectId = (await h.installPurchaseRequest()).projectId;
  });
  afterAll(async () => {
    await h?.close();
  });

  /** A row an interrupted request left in flight, `ageMs` ago. */
  const inFlight = (
    person: Person,
    operation: string,
    input: unknown,
    key: string,
    ageMs: number,
  ) =>
    h.sql(person, async (tx) => {
      const { organizationId } = h.organization;
      const actorId = h.people[person].id;
      const parsed = h.service.registry.get(operation)?.input.parse(input);
      const startedAt = new Date(h.clock.now().getTime() - ageMs);
      await tx.execute(
        sql`INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, started_at, expires_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${organizationId}, ${actorId}, ${key}, ${operation}, ${requestHash(operation, parsed)},
                    ${startedAt}, ${new Date(startedAt.getTime() + 86_400_000)}, ${actorId})`,
      );
    });
  const keyRow = (person: Person, key: string) =>
    h.sql(person, (tx) =>
      rows<{ state: string; status: number | null; response: unknown }>(
        tx,
        sql`SELECT state, status, response FROM idempotency_keys WHERE key = ${key}`,
      ),
    );
  const documentsNamed = (name: string) =>
    h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM documents WHERE name = ${name}`));
  /** The `document.created` events the requester wrote, which they read as their writer. */
  const documentEvents = async () =>
    (
      await h.sql("requester", (tx) =>
        rows<{ n: number }>(
          tx,
          sql`SELECT count(*)::int AS n FROM events WHERE type = 'document.created'`,
        ),
      )
    )[0]?.n;
  const newestSequence = () =>
    newestEventSequence(h.db, {
      organizationId: h.organization.organizationId,
      actorId: h.people.admin.id,
    });
  const decisionsOn = (caseId: string) =>
    h.sql("admin", (tx) => rows(tx, sql`SELECT id FROM decisions WHERE case_id = ${caseId}`));
  const submitted = async () => {
    const started = (await h.startPurchase({ amount: "100" })) as { case: { id: string } };
    await h.bindQuoteAndJustification(started.case.id);
    return {
      project_id: projectId,
      case_id: started.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    };
  };

  it("stores the answer in the transaction of its effect: both commit, or neither does", async () => {
    const key = fresh("with-effect");
    const input = { project_id: projectId, document_type_slug: "quote", name: key };
    const fn = `stop_${key.replaceAll("-", "_")}`;
    // The completion fails after the handler's work: the work goes with it.
    await h.db.execute(
      sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.key = '${key}' THEN RAISE EXCEPTION 'stopped'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER ${fn} BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION ${fn}();`),
    );
    const eventsBefore = await documentEvents();
    try {
      await expect(
        h.runFull("create-document", "requester", input, { idempotencyKey: key }),
      ).rejects.toThrow();
    } finally {
      await h.db.execute(sql.raw(`DROP TRIGGER ${fn} ON idempotency_keys; DROP FUNCTION ${fn}();`));
    }
    expect(await documentsNamed(key)).toHaveLength(0);
    expect(await keyRow("requester", key)).toHaveLength(0);
    // The answer is stored after the events, in their transaction: they rolled back with it.
    expect(await documentEvents()).toBe(eventsBefore);

    const first = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(await documentsNamed(key)).toHaveLength(1);
    expect(await keyRow("requester", key)).toEqual([
      { state: "completed", status: first.status, response: first.body },
    ]);
    // Its sync id is its own event's, stored with the answer (ADR 0011).
    expect(first.syncId).toBe(await newestSequence());
    const stored = await h.sql("requester", (tx) =>
      rows<{ sync_id: string }>(tx, sql`SELECT sync_id FROM idempotency_keys WHERE key = ${key}`),
    );
    expect(stored).toEqual([{ sync_id: String(first.syncId) }]);
    // A later write moves the feed on; the replay still answers the first request's sync id.
    const later = await h.runFull("create-document", "requester", { ...input, name: `${key}-2` });
    expect(later.syncId).toBeGreaterThan(first.syncId);
    const again = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(again).toEqual({ ...first, replayed: true });
    expect(await documentsNamed(key)).toHaveLength(1);
  });

  it("refuses a key longer than 255 characters before claiming it, and takes one of 255", async () => {
    const long = "k".repeat(256);
    const input = { project_id: projectId, document_type_slug: "quote", name: fresh("long-key") };
    await expect(
      h.runFull("create-document", "requester", input, { idempotencyKey: long }),
    ).rejects.toMatchObject({ code: "invalid", status: 400 });
    expect(await documentsNamed(input.name)).toHaveLength(0);
    expect(await keyRow("requester", long)).toHaveLength(0);
    const taken = await h.runFull("create-document", "requester", input, {
      idempotencyKey: "k".repeat(255),
    });
    expect(taken.status).toBe(201);
  });

  it("takes a stale row over and runs a soft write once", async () => {
    const key = fresh("stale-soft");
    const input = { project_id: projectId, document_type_slug: "quote", name: key };
    await inFlight("requester", "create-document", input, key, 3_600_000);
    const first = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(first.replayed).toBe(false);
    const again = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(again.replayed).toBe(true);
    expect(await documentsNamed(key)).toHaveLength(1);
  });

  it("takes a stale row over and runs a command once", async () => {
    const input = await submitted();
    const key = fresh("stale-command");
    await inFlight("requester", "decide", input, key, 3_600_000);
    const first = await h.runFull("decide", "requester", input, { idempotencyKey: key });
    expect(first.replayed).toBe(false);
    const again = await h.runFull("decide", "requester", input, { idempotencyKey: key });
    expect(again).toEqual({ ...first, replayed: true });
    expect(await decisionsOn(input.case_id)).toHaveLength(1);
  });

  it("replays a command retried under its key from a case read again, whatever version it sends", async () => {
    const input = await submitted();
    const key = fresh("newer-version");
    const seen = await h.run<{ case: { version: number } }>("get-case", "requester", {
      project_id: input.project_id,
      case_id: input.case_id,
    });
    const sent = { ...input, expected_version: seen.case.version };
    const first = await h.runFull("decide", "requester", sent, { idempotencyKey: key });
    expect(first.replayed).toBe(false);
    // The answer was lost; the client read the case again, now at the version the decision made.
    const newer = (first.body as { case: { version: number } }).case.version;
    expect(newer).toBeGreaterThan(sent.expected_version);
    const again = await h.runFull(
      "decide",
      "requester",
      { ...input, expected_version: newer },
      { idempotencyKey: key },
    );
    expect(again).toEqual({ ...first, replayed: true });
    expect(await decisionsOn(input.case_id)).toHaveLength(1);
  });

  it("answers a repeat in flight 409 and a different body 422, and runs nothing", async () => {
    const input = await submitted();
    const key = fresh("in-flight");
    await inFlight("requester", "decide", input, key, 1000);
    await expect(
      h.runFull("decide", "requester", input, { idempotencyKey: key }),
    ).rejects.toSatisfy((e) => isServiceError(e, "in_flight") && e.status === 409);
    await expect(
      h.runFull("decide", "requester", { ...input, outcome: "Other" }, { idempotencyKey: key }),
    ).rejects.toSatisfy((e) => isServiceError(e, "idempotency_mismatch") && e.status === 422);
    expect(await decisionsOn(input.case_id)).toHaveLength(0);
  });

  it("rolls back a request that outlived its claim and stores nothing under the retry's claim", async () => {
    const key = fresh("outlived");
    const input = { project_id: projectId, document_type_slug: "quote", name: key };
    const fn = `slow_${key.replaceAll("-", "_")}`;
    await h.db.execute(
      sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.name = '${key}' THEN PERFORM pg_sleep(1.5); END IF; RETURN NEW; END $$;
        CREATE TRIGGER ${fn} AFTER INSERT ON documents FOR EACH ROW EXECUTE FUNCTION ${fn}();`),
    );
    const eventsBefore = await documentEvents();
    try {
      const original = h
        .runFull("create-document", "requester", input, { idempotencyKey: key })
        .then(
          () => null,
          (e: unknown) => e,
        );
      await untilWaiting(h, sql`wait_event = 'PgSleep'`);
      const parsed = h.service.registry.get("create-document")?.input.parse(input);
      const taker = await claimKey(
        h.db,
        { organizationId: h.organization.organizationId, actorId: h.people.requester.id },
        {
          key,
          operation: "create-document",
          hash: requestHash("create-document", parsed),
          now: new Date(h.clock.now().getTime() + 3_600_000),
        },
      );
      expect(isServiceError(await original, "in_flight")).toBe(true);
      expect(await documentsNamed(key)).toHaveLength(0);
      // Its events were written before the claim was found gone, and rolled back with the rest.
      expect(await documentEvents()).toBe(eventsBefore);
      expect(
        await h.sql("requester", (tx) =>
          rows(tx, sql`SELECT id, state FROM idempotency_keys WHERE key = ${key}`),
        ),
      ).toEqual([{ id: taker, state: "in_flight" }]);
    } finally {
      await h.db.execute(sql.raw(`DROP TRIGGER ${fn} ON documents; DROP FUNCTION ${fn}();`));
    }
  });

  it("stores a refusal and replays it", async () => {
    const input = { ...(await submitted()), requirement_id: "approval", outcome: "Approve" };
    const key = fresh("refused");
    const refusal = (e: unknown) => isServiceError(e, "refused") && e.status === 422;
    await expect(h.runFull("decide", "approver", input, { idempotencyKey: key })).rejects.toSatisfy(
      (e) => refusal(e) && !e.replayed,
    );
    await expect(h.runFull("decide", "approver", input, { idempotencyKey: key })).rejects.toSatisfy(
      (e) => refusal(e) && e.replayed === true,
    );
    expect((await keyRow("approver", key))[0]).toMatchObject({ state: "completed", status: 422 });
  });

  it("stores no answer when a port is away, so the retry with the key runs the operation", async () => {
    const name = fresh("away");
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: projectId,
      document_type_slug: "quote",
      name,
    });
    const bytes = new TextEncoder().encode(name);
    h.ports.source.files[name] = { name: "away.txt", bytes, contentType: "text/plain" };
    const listed = await h.run<{ items: { id: string; version?: string }[] }>(
      "list-source-items",
      "requester",
      { provider: "memory" },
    );
    const version = listed.items.find((i) => i.id === name)?.version;
    const input = { document_id: document.id, provider: "memory", item_id: name, version };
    const key = fresh("away");
    const { fetch } = h.ports.source;
    h.ports.source.fetch = async () => {
      throw new PortError("provider_error", "The source is away.");
    };
    try {
      await expect(
        h.runFull("import-source-item", "requester", input, { idempotencyKey: key }),
      ).rejects.toSatisfy((e) => isServiceError(e, "unavailable") && e.status === 503);
    } finally {
      h.ports.source.fetch = fetch;
    }
    expect(await keyRow("requester", key)).toEqual([]);
    const retried = await h.runFull("import-source-item", "requester", input, {
      idempotencyKey: key,
    });
    expect(retried).toMatchObject({ status: 201, replayed: false });
  });

  it("stores no answer when a limit refuses it, so the same request with the key runs once the wait is over", async () => {
    // The minute's exports used up as lists.test.ts uses them: each real one reads the whole list.
    h.clock.advance(60_000);
    for (let i = 0; i < LIST_EXPORTS_PER_MINUTE; i++)
      limitListExports({ actor: h.people.reviewer, now: h.clock.now() });
    const key = fresh("limited");
    const input = { project_id: projectId };
    await expect(
      h.runFull("export-cases", "reviewer", input, { idempotencyKey: key }),
    ).rejects.toSatisfy((e) => isServiceError(e, "too_many_requests") && e.status === 429);
    expect(await keyRow("reviewer", key)).toEqual([]);
    h.clock.advance(60_000);
    const retried = await h.runFull("export-cases", "reviewer", input, { idempotencyKey: key });
    expect(retried).toMatchObject({ status: 200, replayed: false });
  });

  it("takes over only a row still in flight, not one its request completes meanwhile", async () => {
    const key = fresh("completing");
    const input = { project_id: projectId, document_type_slug: "quote", name: key };
    await inFlight("requester", "create-document", input, key, 3_600_000);
    const parsed = h.service.registry.get("create-document")?.input.parse(input);
    const fn = `pause_${key.replaceAll("-", "_")}`;
    // The retry reads the row in flight, then its delete waits while the original completes it.
    await h.db.execute(
      sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(0.6); RETURN NULL; END $$;
        CREATE TRIGGER ${fn} BEFORE DELETE ON idempotency_keys FOR EACH STATEMENT EXECUTE FUNCTION ${fn}();`),
    );
    try {
      const taking = claimKey(
        h.db,
        { organizationId: h.organization.organizationId, actorId: h.people.requester.id },
        {
          key,
          operation: "create-document",
          hash: requestHash("create-document", parsed),
          now: h.clock.now(),
        },
      ).catch((e: unknown) => e);
      await untilWaiting(h, sql`wait_event = 'PgSleep'`);
      await h.sql("requester", (tx) =>
        tx.execute(
          sql`UPDATE idempotency_keys SET state = 'completed', status = 201, response = '{}'::jsonb WHERE key = ${key}`,
        ),
      );
      expect(isServiceError(await taking, "in_flight")).toBe(true);
    } finally {
      await h.db.execute(sql.raw(`DROP TRIGGER ${fn} ON idempotency_keys; DROP FUNCTION ${fn}();`));
    }
    expect(await keyRow("requester", key)).toEqual([
      { state: "completed", status: 201, response: {} },
    ]);
  });
});
