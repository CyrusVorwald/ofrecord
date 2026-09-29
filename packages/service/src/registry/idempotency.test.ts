import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { claimKey, completeKey, requestHash } from "./idempotency.ts";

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
    await h.close();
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
    try {
      await expect(
        h.runFull("create-document", "requester", input, { idempotencyKey: key }),
      ).rejects.toThrow();
    } finally {
      await h.db.execute(sql.raw(`DROP TRIGGER ${fn} ON idempotency_keys; DROP FUNCTION ${fn}();`));
    }
    expect(await documentsNamed(key)).toHaveLength(0);
    expect(await keyRow("requester", key)).toHaveLength(0);

    const first = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(await documentsNamed(key)).toHaveLength(1);
    expect(await keyRow("requester", key)).toEqual([
      { state: "completed", status: first.status, response: first.body },
    ]);
    const again = await h.runFull("create-document", "requester", input, { idempotencyKey: key });
    expect(again).toEqual({ ...first, replayed: true });
    expect(await documentsNamed(key)).toHaveLength(1);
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

  it("stores an answer under its own claim, not under the claim of a retry that took it over", async () => {
    const key = fresh("outlived");
    const session = {
      organizationId: h.organization.organizationId,
      actorId: h.people.requester.id,
    };
    const claimed = { key, operation: "create-document", hash: "h" };
    const first = await claimKey(h.db, session, { ...claimed, now: new Date(0) });
    const retry = await claimKey(h.db, session, { ...claimed, now: new Date(3_600_000) });
    expect(typeof first).toBe("string");
    expect(typeof retry).toBe("string");
    expect(retry).not.toBe(first);
    const answer = { status: 201, body: { id: "x" } };
    const complete = (claim: unknown) =>
      h.sql("requester", (tx) => completeKey(tx, claim as string, answer));
    expect(await complete(first)).toBe(false);
    expect(await keyRow("requester", key)).toMatchObject([{ state: "in_flight" }]);
    expect(await complete(retry)).toBe(true);
    expect(await keyRow("requester", key)).toMatchObject([{ state: "completed", status: 201 }]);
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
});
