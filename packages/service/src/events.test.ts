import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eventTypes } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eventsAfter, newestEventQuery, newestEventSequence } from "./events.ts";
import { runInContext, writeEvents } from "./registry/context.ts";
import { rows, type Tx } from "./session/index.ts";
import { lockTx } from "./sql.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
  untilWaiting,
} from "./testing/harness.ts";

describe("event types", () => {
  it("are each named in the Events section of docs/api-surface.md, Phase 1's, the slice's, or wave 4's, 5's, or 6's", () => {
    const doc = readFileSync(join(import.meta.dirname, "../../../docs/api-surface.md"), "utf8");
    const section = /### Events\n([\s\S]*?)\n## /.exec(doc)?.[1] ?? "";
    const phase1 = /^Phase 1:.*$/m.exec(section)?.[0] ?? "";
    const slice = /^The assisted submission slice \(A\) adds .*$/m.exec(section)?.[0] ?? "";
    expect(phase1).not.toBe("");
    expect(slice).not.toBe("");
    const wave4 = /^Wave 4 adds .*$/m.exec(section)?.[0] ?? "";
    expect(wave4).not.toBe("");
    const wave5 = /^Wave 5 adds .*$/m.exec(section)?.[0] ?? "";
    const wave6 = /^Wave 6 adds .*$/m.exec(section)?.[0] ?? "";
    const named = `${phase1} ${slice} ${wave4} ${wave5} ${wave6}`;
    expect(eventTypes.filter((type) => !named.includes(`\`${type}\``))).toEqual([]);
    expect(new Set(eventTypes).size).toBe(eventTypes.length);
  });
});

/**
 * Every event carries the Project of its subject, null for an Organization-level one, and an event
 * naming a Case carries that Case's Project (docs/api-surface.md, Events).
 */
describe.skipIf(!hasDatabase())("events carry their Project", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let projectId: string;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    projectId = h.organization.projectId;
  });
  afterAll(async () => {
    await h?.close();
  });

  const HOUR = 3_600_000;
  type Stored = { type: string; project_id: string | null };
  /** The stored events of a type about a subject, or of every type naming a Case. */
  const stored = (filter: { type?: string; subjectId?: string; caseId?: string }) =>
    h.sql("admin", (tx) =>
      rows<Stored>(
        tx,
        sql`SELECT type, project_id::text AS project_id FROM events
             WHERE (${filter.type ?? null}::text IS NULL OR type = ${filter.type ?? null})
               AND (${filter.subjectId ?? null}::uuid IS NULL OR subject_id = ${filter.subjectId ?? null}::uuid)
               AND (${filter.caseId ?? null}::uuid IS NULL OR case_id = ${filter.caseId ?? null}::uuid)
             ORDER BY id`,
      ),
    );
  const projectsOf = async (filter: Parameters<typeof stored>[0]) => [
    ...new Set((await stored(filter)).map((e) => e.project_id)),
  ];

  const newDocument = async (name: string, project: string | null) =>
    (
      await h.run<{ id: string }>("create-document", "admin", {
        project_id: project,
        document_type_slug: "quote",
        name,
      })
    ).id;
  const upload = async (documentId: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    const started = await h.run<{ file_id: string }>("create-document-version", "admin", {
      document_id: documentId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${started.file_id}`,
      bytes,
      "text/plain",
    );
    return h.run<{ id: string }>("confirm-document-version", "admin", {
      document_id: documentId,
      file_id: started.file_id,
      original_name: `${text}.txt`,
    });
  };

  /** The `definition.changed` events about one definition: each one's kind, version, and Project. */
  const changes = (subjectId: string) =>
    h.sql("admin", (tx) =>
      rows<{ payload: unknown; project_id: string | null }>(
        tx,
        sql`SELECT payload, project_id::text AS project_id FROM events
             WHERE type = 'definition.changed' AND subject_id = ${subjectId} ORDER BY sequence`,
      ),
    );

  it("announces each definition's change once, by kind, with its Project or none", async () => {
    const schema = {
      schemaVersion: 1,
      fields: [{ slug: "reason", label: "Reason", type: "text" }],
    };
    const { form } = await h.run<{ form: { id: string } }>("create-form", "admin", {
      project_id: projectId,
      name: "Event form",
      slug: "event-form",
      schema,
    });
    await h.run("save-form-version", "admin", { form_id: form.id, schema });
    expect(await changes(form.id)).toEqual(
      [undefined, 1, 2].map((v) => ({
        payload: v ? { kind: "form", version_number: v } : { kind: "form" },
        project_id: projectId,
      })),
    );
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      name: "Event policy",
      slug: "event-policy",
    });
    await h.run("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Version one.",
      effective_from: "2025-01-01",
    });
    expect(await changes(policy.id)).toEqual([
      { payload: { kind: "policy" }, project_id: null },
      { payload: { kind: "policy", version_number: 1 }, project_id: null },
    ]);
    // Enabling a template announces each thing it made, the process with its first version.
    expect(await changes(purchase.processId)).toEqual([
      { payload: { kind: "process" }, project_id: projectId },
      { payload: { kind: "process", version_number: 1 }, project_id: projectId },
    ]);
    const attribute = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Event note",
      slug: "event_note",
      type: "text",
    });
    await h.run("update-attribute", "admin", { attribute_id: attribute.id, name: "Event notes" });
    await h.run("archive-attribute", "admin", { attribute_id: attribute.id });
    expect(await changes(attribute.id)).toEqual(
      Array(3).fill({ payload: { kind: "attribute" }, project_id: projectId }),
    );
    await h.run("update-object", "admin", { object_id: purchase.objectId, name: "Purchase" });
    expect((await changes(purchase.objectId)).at(-1)).toEqual({
      payload: { kind: "object" },
      project_id: projectId,
    });
  });

  it("names the Case's Project on every Case event", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Event vendor" });
    await h.bindQuoteAndJustification(started.case.id);
    const events = await stored({ caseId: started.case.id });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["case.command_applied", "assignment.created", "evidence.added"]),
    );
    expect([...new Set(events.map((e) => e.project_id))]).toEqual([projectId]);
  });

  it("names the Record's Project, or none for an Organization-level Record", async () => {
    const party = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Acme" },
    });
    await h.run("update-record", "admin", { record_id: party.id, values: { name: "Acme Ltd" } });
    expect(await projectsOf({ type: "record.updated", subjectId: party.id })).toEqual([null]);
    const started = await h.startPurchase({ amount: "900", vendor: "Record vendor" });
    await h.run("update-record", "requester", {
      record_id: started.case.record_id,
      values: { vendor: "Record vendor two" },
    });
    expect(await projectsOf({ type: "record.updated", subjectId: started.case.record_id })).toEqual(
      [projectId],
    );
  });

  it("names the Project of the Case or Record commented on", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Comment vendor" });
    const onCase = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: started.case.id,
      body: "On the case.",
    });
    expect(await projectsOf({ type: "comment.created", subjectId: onCase.id })).toEqual([
      projectId,
    ]);
    const party = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Commented party" },
    });
    const onRecord = await h.run<{ id: string }>("create-comment", "admin", {
      record_id: party.id,
      body: "On the party.",
    });
    expect(await projectsOf({ type: "comment.created", subjectId: onRecord.id })).toEqual([null]);
    await h.run("delete-comment", "requester", { comment_id: onCase.id });
    await h.run("delete-comment", "admin", { comment_id: onRecord.id });
    expect(await projectsOf({ type: "comment.deleted", subjectId: onCase.id })).toEqual([
      projectId,
    ]);
    expect(await projectsOf({ type: "comment.deleted", subjectId: onRecord.id })).toEqual([null]);
  });

  it("names the Document's Project on processing, and the Case's on a stale binding", async () => {
    const inProject = await newDocument("Project quote", projectId);
    const first = await upload(inProject, "project quote one");
    await h.drain();
    expect(await projectsOf({ type: "document_version.ready", subjectId: first.id })).toEqual([
      projectId,
    ]);

    // An Organization-level Document bound to a Case: its own events name no Project, the stale
    // event names the Case, so it carries the Case's Project.
    const shared = await newDocument("Shared quote", null);
    const bound = await upload(shared, "shared quote one");
    await h.drain();
    expect(await projectsOf({ type: "document_version.ready", subjectId: bound.id })).toEqual([
      null,
    ]);
    const started = await h.startPurchase({ amount: "900", vendor: "Stale vendor" });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: bound.id,
      requirement_id: "documents",
    });
    await upload(shared, "shared quote two");
    await h.drain();
    expect(await projectsOf({ type: "document_version.stale", subjectId: bound.id })).toEqual([
      projectId,
    ]);

    h.ports.documentProcessing.failing = true;
    let failed: { id: string };
    try {
      failed = await upload(shared, "unreadable");
      for (let i = 0; i < 8; i++) {
        h.clock.advance(2 * HOUR);
        await h.drain();
      }
    } finally {
      h.ports.documentProcessing.failing = false;
    }
    expect(await projectsOf({ type: "document_version.failed", subjectId: failed.id })).toEqual([
      null,
    ]);
  });

  it("names the Case's Project on an overdue deadline", async () => {
    const submitted = await h.submittedPurchase({ vendor: "Overdue vendor" });
    h.clock.advance(80 * HOUR);
    await h.drain();
    const overdue = await stored({ type: "assignment.overdue", caseId: submitted.id });
    expect(overdue.length).toBeGreaterThan(0);
    expect([...new Set(overdue.map((e) => e.project_id))]).toEqual([projectId]);
  });

  it("names the package's Project on a generated Audit package", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Package vendor" });
    const asked = await h.run<{ id: string }>("generate-audit-package", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      formats: ["json"],
    });
    for (let i = 0; i < 4; i++) {
      await h.drain();
      h.clock.advance(HOUR);
    }
    expect(await projectsOf({ type: "audit_package.generated", subjectId: asked.id })).toEqual([
      projectId,
    ]);
  });
});

/** A UUIDv7 carrying an instant a year ahead, as a process whose clock runs ahead would mint. */
const idAYearAhead = () => {
  const ms = (Date.now() + 365 * 86_400_000).toString(16).padStart(12, "0");
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7${randomUUID().slice(15)}`;
};

/**
 * The stream reads events in `sequence` order, which rises in commit order within an Organization,
 * and moves its cursor past events a Member cannot see with the Organization's newest sequence, a
 * number and not a row (apps/api/src/events.ts).
 */
describe.skipIf(!hasDatabase())("the order the stream reads", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("reads an event committed after one with a higher id after it, whatever the ids say", async () => {
    const admin = { organizationId: h.organization.organizationId, actorId: h.people.admin.id };
    const ahead = idAYearAhead();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, created_by_actor_id)
            VALUES (${ahead}, ${admin.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', ${admin.actorId})`,
      ),
    );
    const aheadSequence = await newestEventSequence(h.db, admin);
    await h.inContext("admin", async (ctx) =>
      ctx.emit([{ type: "record.updated", subjectId: randomUUID(), projectId: null, payload: {} }]),
    );
    const read = await eventsAfter(h.db, admin, aheadSequence);
    const [only, ...rest] = read;
    expect(rest).toHaveLength(0);
    expect(only && only.message.id < ahead).toBe(true);
  });

  it("gives a transaction's events sequences in the order they were queued, the System's among them", async () => {
    const subjects = Array.from({ length: 40 }, () => randomUUID());
    // Runs of the writer's events and of the System's, each run one statement (R3-S1).
    const bySystem = (n: number) => Math.floor(n / 7) % 2 === 1;
    await h.inContext("admin", async (ctx) =>
      ctx.emit(
        subjects.map((subjectId, n) => ({
          type: "record.updated" as const,
          subjectId,
          projectId: null,
          payload: { n },
          ...(bySystem(n) ? { system: true } : {}),
        })),
      ),
    );
    const written = await h.sql("admin", (tx) =>
      rows<{ subject_id: string; sequence: string }>(
        tx,
        sql`SELECT subject_id, sequence FROM events
             WHERE subject_id = ANY(${`{${subjects.join(",")}}`}::uuid[]) ORDER BY sequence`,
      ),
    );
    expect(written.map((w) => w.subject_id)).toEqual(subjects);
    expect(Number(written.at(-1)?.sequence)).toBe(
      await newestEventSequence(h.db, {
        organizationId: h.organization.organizationId,
        actorId: h.people.admin.id,
      }),
    );
  });

  it("answers the newest sequence of every Project, while the Member reads none of the rows", async () => {
    const reviewer = {
      organizationId: h.organization.organizationId,
      actorId: h.people.reviewer.id,
    };
    await h.revokeGrants("reviewer");
    const before = await newestEventSequence(h.db, reviewer);
    const started = await h.startPurchase({ amount: "10", vendor: "Unseen" });
    const newest = await newestEventSequence(h.db, reviewer);
    const written = await h.sql("admin", (tx) =>
      rows<{ sequence: string }>(
        tx,
        sql`SELECT sequence FROM events WHERE case_id = ${started.case.id} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(newest).toBe(Number(written[0]?.sequence));
    expect(newest !== null && before !== null && newest > before).toBe(true);
    expect(await eventsAfter(h.db, reviewer, before)).toEqual([]);
  });

  it("refuses an event queued after the transaction's events were written, rather than lose it", async () => {
    const late = runInContext(
      h.deps,
      h.caller("approver"),
      {
        auditSubject: { kind: "operation", detail: {} },
        settle: async (ctx) => {
          ctx.emit([{ type: "draft.changed", subjectId: "x", projectId: null, payload: {} }]);
        },
      },
      async () => null,
    );
    await expect(late).rejects.toThrow(
      "An event was queued after the transaction's events were written.",
    );
  });

  it("reads the newest sequence from the Organization's index", async () => {
    const plan = await h.sql("admin", async (tx) =>
      JSON.stringify(
        (
          await tx.execute(
            sql`EXPLAIN (FORMAT JSON) ${newestEventQuery(h.organization.organizationId)}`,
          )
        ).rows,
      ),
    );
    expect(plan).toContain("events_organization_id_sequence_idx");
  });
});

/**
 * A command holds its Case `FOR NO KEY UPDATE` and then asks for the events lock; an event insert
 * under that lock needs `KEY SHARE` on the Case it names, which `NO KEY UPDATE` grants (DECISIONS,
 * the lock order). `FOR UPDATE` would close a cycle Postgres breaks by aborting one of them.
 */
describe.skipIf(!hasDatabase())("the events lock", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("lets an event name a Case whose command waits for the lock, with no deadlock", async () => {
    const started = await h.startPurchase({ amount: "900", vendor: "Lock order" });
    const caseId = started.case.id;
    const { organizationId } = h.organization;
    const locked = Promise.withResolvers<void>();
    const commandWaits = Promise.withResolvers<void>();
    const holding = h.sql("admin", async (tx) => {
      await lockTx(tx, "events", organizationId);
      locked.resolve();
      await commandWaits.promise;
      const scope = { organizationId, actorId: h.people.admin.id, now: h.clock.now() };
      const event = { type: "case.updated" as const, subjectId: caseId, caseId, payload: {} };
      return writeEvents(
        tx,
        scope,
        [{ ...event, projectId: h.organization.projectId }],
        h.deps.followers,
      );
    });
    await locked.promise;
    const command = h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: caseId,
      reason: "Paused.",
    });
    await untilWaiting(h, sql`wait_event_type = 'Lock' AND wait_event = 'advisory'`);
    commandWaits.resolve();
    const [written] = await Promise.all([holding, command]);
    expect(written).toBeGreaterThan(0);
  });

  it("reads the System Actor once and asks every follower in one savepoint", async () => {
    const started = await h.startPurchase({ amount: "120", vendor: "Followers" });
    const caseId = started.case.id;
    const dialect = new PgDialect();
    const count = { systemReads: 0, savepoints: 0 };
    const counted = (tx: Tx): Tx =>
      new Proxy(tx, {
        get(target, key, receiver) {
          if (key === "execute")
            return (query: SQL) => {
              if (dialect.sqlToQuery(query).sql.includes("system_actor_id")) count.systemReads++;
              return target.execute(query);
            };
          if (key === "transaction")
            return (fn: (inner: Tx) => Promise<unknown>) => {
              count.savepoints++;
              return target.transaction((inner) => fn(counted(inner)));
            };
          return Reflect.get(target, key, receiver);
        },
      });
    const rolledBack = new Error("rolled back");
    await h
      .sql("admin", async (tx) => {
        const scope = {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        };
        const projectId = h.organization.projectId;
        await writeEvents(
          counted(tx),
          scope,
          [
            {
              type: "case.updated",
              subjectId: caseId,
              caseId,
              projectId,
              payload: {},
              system: true,
            },
            { type: "record.updated", subjectId: randomUUID(), projectId, payload: {} },
          ],
          h.deps.followers,
        );
        throw rolledBack;
      })
      .catch((error: unknown) => {
        if (error !== rolledBack) throw error;
      });
    // One read of the System Actor; one savepoint for the followers' probes, one for the System's event.
    expect(count).toEqual({ systemReads: 1, savepoints: 2 });
  });
});
