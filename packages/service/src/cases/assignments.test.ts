import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { CaseListItem, CaseDetail as Detail, ProcessDefinition } from "@ofrecord/schemas";
import { SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { assemblePackage } from "../audit-package/job.ts";
import { issueMagicLink } from "../auth/magic-links.ts";
import { isServiceError } from "../errors.ts";
import { runInContext } from "../registry/context.ts";
import { rows, type Tx } from "../session/index.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isClean,
  type Person,
} from "../testing/harness.ts";
import { caseCommands, runCaseCommand } from "./command.ts";
import { type LoadedCase, loadCase, loadCases } from "./load-state.ts";
import { projectionReport, repairProjections } from "./projections.ts";
import { listAssignments } from "./reads.ts";
import { caseFacts, caseFactsOf } from "./summary.ts";

/**
 * Assignments as the command transaction and the projection repair keep them, and as the inbox
 * and the Case list read them: rows written under earlier rules converge, a repair never rewrites
 * the past, and a person is shown only the work they may do.
 */
type Row = {
  id: string;
  requirement_id: string;
  assignee_actor_id: string | null;
  assignee_role: string | null;
  status: string;
};
type Page<T> = { items: T[]; next_cursor: string | null };

const MINUTE = 60_000;

/** The transaction, recording the text of each statement it runs into `statements`. */
function recordStatements(tx: Tx, statements: string[]): Tx {
  const dialect = new PgDialect();
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property !== "execute") return Reflect.get(target, property, receiver);
      return (query: Parameters<Tx["execute"]>[0]) => {
        if (query instanceof SQL) statements.push(dialect.sqlToQuery(query).sql);
        return target.execute(query);
      };
    },
  });
}

/** `target`'s member, a method bound to it, so a proxy passes on what it does not change. */
const member = (target: object, property: string | symbol) => {
  const value = Reflect.get(target, property);
  return typeof value === "function" ? value.bind(target) : value;
};

/**
 * The database with each transaction's statements recorded, the context's own as well as a
 * handler's: every statement a client checked out of its pool runs, as `withSession` holds one.
 */
const recordingDb = (db: Db, statements: string[]): Db => {
  const pool = new Proxy(db.$client, {
    get(target, property) {
      if (property !== "connect") return member(target, property);
      return async () => {
        const client = await target.connect();
        return new Proxy(client, {
          get(held, name) {
            if (name !== "query") return member(held, name);
            return (query: string | { text: string }, ...rest: unknown[]) => {
              statements.push(typeof query === "string" ? query : query.text);
              return (held.query as (...args: unknown[]) => unknown)(query, ...rest);
            };
          },
        });
      };
    },
  });
  return new Proxy(db, {
    get: (target, property, receiver) =>
      property === "$client" ? pool : Reflect.get(target, property, receiver),
  });
};

describe.skipIf(!hasDatabase())("assignments", () => {
  let h: Harness;
  let projectId: string;
  let objectId: string;
  const scope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  const openRows = (caseId: string, requirementId?: string) =>
    h.sql("admin", (tx) =>
      rows<Row>(
        tx,
        sql`SELECT a.id, cr.requirement_id, a.assignee_actor_id, a.assignee_role, a.status
              FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND a.status = 'open'
               ${requirementId ? sql`AND cr.requirement_id = ${requirementId}` : sql``}
             ORDER BY a.id`,
      ),
    );
  /** The Case's events of `where`, the assignment events unless named, in order. */
  const assignmentEvents = (caseId: string, where = sql`AND type LIKE 'assignment.%'`) =>
    h.sql("admin", (tx) =>
      rows<{ type: string; subject_id: string; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT type, subject_id, payload FROM events WHERE case_id = ${caseId} ${where} ORDER BY sequence`,
      ),
    );
  /** An open copy of an assignment row that no command wrote, opened `at` if given; answers its id. */
  const insertDuplicate = async (tx: Tx, sourceId: string, at?: Date) => {
    const id = uuidv7();
    await tx.execute(
      sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_role, status, ${at ? sql`created_at, updated_at, ` : sql``}created_by_actor_id)
          SELECT ${id}, organization_id, project_id, case_id, case_requirement_id, assignee_role, 'open', ${at ? sql`${at}, ${at}, ` : sql``}${h.people.admin.id}
            FROM assignments WHERE id = ${sourceId}`,
    );
    return id;
  };
  const report = (caseId: string) =>
    h.sql("admin", (tx) => projectionReport(tx, { caseId, now: h.clock.now() }));
  const repair = (caseId: string) =>
    h.inContext("admin", (ctx) => repairProjections(ctx, scope(), caseId));
  const listCases = (person: Person, input: Record<string, unknown> = {}) =>
    h.run<Page<CaseListItem>>("list-cases", person, {
      project_id: projectId,
      limit: 200,
      ...input,
    });
  /** Every open assignment waiting on the person, read page by page. */
  const mine = async (person: Person) =>
    (await h.runAll<Page<Row>>("list-assignments", person, { mine: true })).flatMap((p) => p.items);
  /** A purchase of 10, below Legal review's threshold, with its documents submitted. */
  async function smallSubmitted() {
    const started = await h.startPurchase({ amount: "10", vendor: "Fabrikam" });
    await h.bindQuoteAndJustification(started.case.id);
    await h.drain();
    await h.decide("requester", started.case.id, "documents", "Submit");
    return started.case.id;
  }

  /** The ZIP of a Case's Audit package as of `at`, generated at `at` so only the Case decides its bytes. */
  const packageAt = async (caseId: string, at: Date) => {
    const bundle = await h.sql("admin", (tx) => buildBundle(tx, { caseId, projectId, asOf: at }));
    const assembled = await assemblePackage({
      bundle,
      formats: ["json", "csv"],
      generatedAt: at,
      generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
      pdfRenderer: h.ports.staticPdf,
    });
    return { zip: Buffer.from(assembled.zip), bundle };
  };

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    objectId = installed.objectId;
  });
  afterAll(async () => {
    await h.close();
  });

  /**
   * The rows an earlier build wrote once a Requirement reassigned to named Actors was reassigned
   * back to its policy: one named row per eligible Actor, where the engine now wants one pool row.
   */
  async function oldStyleRows(caseId: string, requirementId: string) {
    const reassign = (ids: string[] | null) =>
      h.run("reassign", "admin", {
        project_id: projectId,
        case_id: caseId,
        requirement_id: requirementId,
        assignee_actor_ids: ids,
      });
    await reassign([h.people.reviewer.id]);
    await reassign(null);
    const [pool] = await openRows(caseId, requirementId);
    expect(pool).toMatchObject({ assignee_actor_id: null, assignee_role: "Finance" });
    await h.sql("admin", async (tx) => {
      await tx.execute(sql`UPDATE assignments SET status = 'cancelled' WHERE id = ${pool?.id}`);
      await tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, status, created_by_actor_id)
            SELECT ${uuidv7()}, organization_id, project_id, case_id, id, ${h.people.reviewer.id}, 'open', ${h.people.admin.id}
              FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = ${requirementId}`,
      );
    });
    expect((await openRows(caseId, requirementId)).map((r) => r.assignee_actor_id)).toEqual([
      h.people.reviewer.id,
    ]);
  }

  it("records nothing for a reassignment to the people already asked", async () => {
    const c = await h.submittedPurchase({ vendor: "Reassign twice" });
    const counts = () =>
      h.sql("admin", async (tx) => {
        const [found] = await rows<{ version: number; history: number; events: number }>(
          tx,
          sql`SELECT (SELECT version FROM cases WHERE id = ${c.id}) AS version,
                     (SELECT count(*)::int FROM case_history WHERE case_id = ${c.id}) AS history,
                     (SELECT count(*)::int FROM events
                       WHERE case_id = ${c.id} AND type = 'case.command_applied') AS events`,
        );
        return found;
      });
    const reassign = (ids: string[] | null) =>
      h.run<{ history_id: string | null; xid: string | null }>("reassign", "admin", {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "budget",
        assignee_actor_ids: ids,
      });
    // Everyone eligible, when no one was reassigned, is the set asked already.
    const before = await counts();
    expect(await reassign(null)).toMatchObject({ history_id: null, xid: null });
    expect(await counts()).toEqual(before);
    const named = await reassign([h.people.reviewer.id, h.people.reviewer.id]);
    expect(named.history_id).toBeTruthy();
    const after = await counts();
    expect(await reassign([h.people.reviewer.id])).toMatchObject({ history_id: null, xid: null });
    expect(await counts()).toEqual(after);
    const history = await h.run<{ items: { command: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: projectId, case_id: c.id },
    );
    expect(history.items.filter((e) => e.command === "reassign").map((e) => e.sentence)).toEqual([
      "You reassigned Budget review to Rowan Reviewer through the API.",
    ]);
  });

  it("closes the named rows a Requirement kept after a reassignment back to its pool once it is decided", async () => {
    const caseId = (await h.submittedPurchase()).id;
    await oldStyleRows(caseId, "budget");
    await h.decide("reviewer", caseId, "budget", "Approve");
    expect(await openRows(caseId, "budget")).toEqual([]);
    const after = await report(caseId);
    expect(isClean(after), JSON.stringify(after)).toBe(true);
  });

  it("converges such rows to the pool row on a command about another Requirement, announcing each row", async () => {
    const caseId = (await h.submittedPurchase()).id;
    await oldStyleRows(caseId, "budget");
    const [named] = await openRows(caseId, "budget");
    await h.decide("reviewer", caseId, "legal", "Approve");
    const [pool] = await openRows(caseId, "budget");
    expect(pool).toMatchObject({ assignee_actor_id: null, assignee_role: "Finance" });
    const after = await report(caseId);
    expect(isClean(after), JSON.stringify(after)).toBe(true);
    // The events name the rows the command closed and opened.
    const events = await assignmentEvents(caseId);
    expect(events).toContainEqual({
      type: "assignment.closed",
      subject_id: named?.id,
      payload: expect.objectContaining({ requirement_id: "budget" }),
    });
    expect(events).toContainEqual({
      type: "assignment.created",
      subject_id: pool?.id,
      payload: { requirement_id: "budget", assignee_actor_id: null },
    });
  });

  it("moves a pool to the Role a migration names: the old pool closes and its links stop, a new one opens, and the past keeps the old Role", async () => {
    const base = purchaseRequestTemplate.process.definition;
    const process = await h.run<{ id: string }>("create-process", "admin", {
      project_id: projectId,
      object_id: objectId,
      name: "Purchase by approvers",
      slug: "purchase-by-approvers",
    });
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: process.id,
      definition: { ...base, name: "Purchase by approvers" },
    });
    const started = await h.startPurchase({
      amount: "10",
      item: "Migrated",
      vendor: "Migrated",
      reason: "Needed.",
      processId: process.id,
    });
    const caseId = started.case.id;
    await h.bindQuoteAndJustification(caseId);
    await h.drain();
    await h.decide("requester", caseId, "documents", "Submit");
    await h.drain();
    const [before] = await openRows(caseId, "budget");
    expect(before?.assignee_role).toBe("Finance");
    const { secret } = await h.linkFor("reviewer", "Budget review is waiting on you.");
    // The Admin who migrates holds the new Role, and is not told of work their own command opened.
    await h.grantRole("admin", "Approver");
    const v2 = await h.run<{ id: string }>("save-process-version", "admin", {
      project_id: projectId,
      process_id: process.id,
      definition: {
        ...base,
        name: "Purchase by approvers",
        requirements: base.requirements.map((r) =>
          r.id === "budget" ? { ...r, assignment: { role: "Approver" } } : r,
        ),
      },
    });
    h.clock.advance(MINUTE);
    const beforeMigration = h.clock.now();
    h.clock.advance(MINUTE);
    const eventsBefore = await h.sql("admin", (tx) =>
      rows<{ max: string | null }>(tx, sql`SELECT max(sequence)::text AS max FROM events`),
    );
    const migrate = { project_id: projectId, case_id: caseId, process_version_id: v2.id };
    // The engine finds the version changes nothing it records; its preview is the one answered.
    const previewed = await h.run("migrate-case", "admin", migrate, { dryRun: true });
    expect(previewed).toMatchObject({ dry_run: true, before: {}, after: {} });
    expect((await openRows(caseId, "budget"))[0]?.id).toBe(before?.id);
    const migrated = await h.run<{ history_id: string | null }>("migrate-case", "admin", migrate);
    expect(migrated.history_id).toBeNull();
    const [after] = await openRows(caseId, "budget");
    expect(after?.assignee_role).toBe("Approver");
    expect(after?.id).not.toBe(before?.id);
    const [old] = await h.sql("admin", (tx) =>
      rows<{ status: string }>(tx, sql`SELECT status FROM assignments WHERE id = ${before?.id}`),
    );
    expect(old?.status).toBe("no_longer_needed");
    expect(isClean(await report(caseId))).toBe(true);
    expect((await mine("approver")).map((a) => a.id)).toContain(after?.id);
    expect((await mine("reviewer")).map((a) => a.id)).not.toContain(after?.id);
    // The old Role's holder can no longer act through the link they were sent.
    expect(await h.service.resolveMagicLink(secret)).toMatchObject({ reason: "revoked" });
    const [link] = await h.sql("admin", (tx) =>
      rows<{ revoked_at: Date | null }>(
        tx,
        sql`SELECT revoked_at FROM magic_links WHERE assignment_id = ${before?.id}`,
      ),
    );
    expect(link?.revoked_at).toBeTruthy();
    // A read as of before the migration shows the pool waiting on the old Role, after on the new.
    const budgetAt = async (at: Date) =>
      (
        await h.run<{
          assignments: { id: string; requirement_id: string; assignee_role: string }[];
        }>("get-case", "admin", { project_id: projectId, case_id: caseId, as_of: at.toISOString() })
      ).assignments.filter((a) => a.requirement_id === "budget");
    expect(await budgetAt(beforeMigration)).toMatchObject([
      { id: before?.id, assignee_role: "Finance" },
    ]);
    expect(await budgetAt(h.clock.now())).toMatchObject([
      { id: after?.id, assignee_role: "Approver" },
    ]);
    // The stream learns of it; the new Role's holders are told, and the acting Admin is not.
    const events = await assignmentEvents(
      caseId,
      sql`AND type LIKE 'assignment.%' AND sequence > ${eventsBefore[0]?.max ?? "0"}::bigint`,
    );
    const [budgetRow] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'budget'`,
      ),
    );
    expect(events).toEqual([
      {
        type: "assignment.reassigned",
        subject_id: budgetRow?.id,
        // The rows that closed and opened, so the delta can read each (ADR 0011).
        payload: { requirement_id: "budget", assignment_ids: [before?.id, after?.id] },
      },
    ]);
    const told = await h.sql("system", (tx) =>
      rows<{ actor_id: string; kind: string }>(
        tx,
        sql`SELECT actor_id, kind FROM notifications WHERE assignment_id = ${after?.id} ORDER BY actor_id`,
      ),
    );
    expect(told).toEqual([{ actor_id: h.people.approver.id, kind: "assigned" }]);
    await h.revokeGrants("admin", { role: "Approver" });
  });

  it("closes a duplicate open row on any command, keeping one", async () => {
    const caseId = await smallSubmitted();
    const [pool] = await openRows(caseId, "budget");
    if (!pool) throw new Error("no budget pool");
    const duplicate = await h.sql("admin", (tx) => insertDuplicate(tx, pool.id));
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "A second look.",
      requirement: {
        id: "second-look",
        name: "Second look",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Finance" },
      },
    });
    expect((await openRows(caseId, "budget")).map((r) => r.id)).toEqual([pool.id]);
    expect(isClean(await report(caseId))).toBe(true);
    const events = await assignmentEvents(caseId, sql`AND type = 'assignment.closed'`);
    expect(events).toContainEqual({
      type: "assignment.closed",
      subject_id: duplicate,
      payload: expect.objectContaining({ requirement_id: "budget", reason: "cancelled" }),
    });
  });

  it("keeps the past as it was when a repair cancels a duplicate: as-of reads and the Audit package do not change", async () => {
    const caseId = await smallSubmitted();
    const [pool] = await openRows(caseId, "budget");
    if (!pool) throw new Error("no budget pool");
    h.clock.advance(MINUTE);
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "A second look.",
      requirement: {
        id: "second-look",
        name: "Second look",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Finance" },
      },
    });
    h.clock.advance(MINUTE);
    // A duplicate of the pool row, open from now, which no command has seen.
    const duplicate = await h.sql("admin", (tx) => insertDuplicate(tx, pool.id, h.clock.now()));
    h.clock.advance(MINUTE);
    const between = h.clock.now();
    h.clock.advance(10 * MINUTE);
    const before = (await packageAt(caseId, between)).zip;
    const repaired = await repair(caseId);
    expect(repaired.assignments.closed.map((a) => a.id)).toEqual([duplicate]);
    const asOf = await h.run<Detail>("get-case", "admin", {
      project_id: projectId,
      case_id: caseId,
      as_of: between.toISOString(),
    });
    expect(asOf.assignments.map((a) => a.id)).toContain(duplicate);
    expect(asOf.assignments.find((a) => a.id === duplicate)?.status).toBe("open");
    expect((await packageAt(caseId, between)).zip.equals(before)).toBe(true);
    // Now it is closed, at the repair's own instant, naming no entry.
    const [closed] = await h.sql("admin", (tx) =>
      rows<{ status: string; completed_by_history_id: string | null; closed_at: Date }>(
        tx,
        sql`SELECT status, completed_by_history_id, closed_at FROM assignments WHERE id = ${duplicate}`,
      ),
    );
    expect(closed).toEqual({
      status: "cancelled",
      completed_by_history_id: null,
      closed_at: h.clock.now(),
    });
  });

  it.each([0, -10 * MINUTE])(
    "keeps a read as of the latest entry when a repair runs on a clock at or behind it (%i ms)",
    async (offset) => {
      const caseId = await smallSubmitted();
      const [pool] = await openRows(caseId, "budget");
      if (!pool) throw new Error("no budget pool");
      const [latest] = await h.sql("admin", (tx) =>
        rows<{ at: Date }>(
          tx,
          sql`SELECT max(occurred_at) AS at FROM case_history WHERE case_id = ${caseId}`,
        ),
      );
      const last = latest?.at as Date;
      const duplicate = await h.sql("admin", (tx) => insertDuplicate(tx, pool.id, last));
      const asOfLast = () =>
        h.run<Detail>("get-case", "admin", {
          project_id: projectId,
          case_id: caseId,
          as_of: last.toISOString(),
        });
      const before = await asOfLast();
      expect(before.assignments.map((a) => a.id)).toContain(duplicate);
      const now = h.clock.now();
      h.clock.set(new Date(last.getTime() + offset));
      try {
        const repaired = await repair(caseId);
        expect(repaired.assignments.closed.map((a) => a.id)).toEqual([duplicate]);
      } finally {
        h.clock.set(now);
      }
      expect((await asOfLast()).assignments).toEqual(before.assignments);
    },
  );

  it("does not fire a deadline again for a row opened after it fired", async () => {
    const caseId = await smallSubmitted();
    await h.drain();
    h.clock.advance(73 * 60 * MINUTE);
    await h.drain();
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "budget",
      assignee_actor_ids: [h.people.reviewer.id],
    });
    await h.drain();
    const overdue = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM events WHERE case_id = ${caseId} AND type = 'assignment.overdue'`,
      ),
    );
    expect(overdue).toHaveLength(1);
  });

  it("prints an open Assignment as it was, however often its bookkeeping is rewritten", async () => {
    const caseId = await smallSubmitted();
    h.clock.advance(MINUTE);
    const at = h.clock.now();
    h.clock.advance(MINUTE);
    const [pool] = await openRows(caseId, "budget");
    if (!pool) throw new Error("no budget pool");
    const before = await packageAt(caseId, at);
    // Actors the engine does not bar, which the next command, about another Requirement, rewrites.
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE assignments SET barred_actor_ids = ARRAY[${h.people.approver.id}]::uuid[] WHERE id = ${pool.id}`,
      ),
    );
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "A second look.",
      requirement: {
        id: "second-look",
        name: "Second look",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Finance" },
      },
    });
    expect((await packageAt(caseId, at)).zip.equals(before.zip)).toBe(true);
    // A read now prints the open row as the package does.
    const live = await h.run<{ assignments: { id: string; updated_at: string }[] }>(
      "get-case",
      "admin",
      { project_id: projectId, case_id: caseId },
    );
    const packaged = before.bundle.cases[0]?.assignments.find((a) => a.id === pool.id);
    expect(live.assignments.find((a) => a.id === pool.id)?.updated_at).toBe(
      new Date(packaged?.updated_at as string | Date).toISOString(),
    );
  });

  it("keeps the duplicate an emailed link still opens, so the person keeps their way in", async () => {
    const caseId = await smallSubmitted();
    const [older] = await openRows(caseId, "budget");
    if (!older) throw new Error("no budget pool");
    const { newer, link } = await h.sql("admin", async (tx) => {
      const newer = await insertDuplicate(tx, older.id);
      await tx.execute(
        sql`UPDATE magic_links SET revoked_at = ${h.clock.now()} WHERE assignment_id = ${older.id}`,
      );
      const link = await issueMagicLink(tx, scope(), {
        actorId: h.people.reviewer.id,
        assignmentId: newer,
        projectId,
        publicUrl: h.publicUrl,
      });
      return { newer, link };
    });
    const repaired = await repair(caseId);
    expect(repaired.assignments.closed.map((a) => a.id)).toEqual([older.id]);
    expect((await openRows(caseId, "budget")).map((r) => r.id)).toEqual([newer]);
    const resolved = await h.service.resolveMagicLink(link.secret);
    expect(resolved.ok).toBe(true);
  });

  it("writes the events last, once the whole Case is read, wherever the handler queues them", async () => {
    const caseId = (await h.submittedPurchase()).id;
    const run = async (fn: Parameters<typeof runInContext>[3]) => {
      const statements: string[] = [];
      const deps = { ...h.deps, db: recordingDb(h.deps.db, statements) };
      const subject = { kind: "operation" as const, detail: {} };
      await runInContext(deps, h.caller("reviewer"), { auditSubject: subject }, fn);
      return statements;
    };
    // Planted: a handler that queues an event before it writes anything else.
    const planted = await run(async (ctx) => {
      ctx.emit([{ type: "record.updated", subjectId: uuidv7(), projectId: null, payload: {} }]);
      await ctx.tx.execute(sql`SELECT 'written after the emit'`);
    });
    expect(planted.findIndex((s) => s.includes("pg_advisory_xact_lock"))).toBeGreaterThan(
      planted.findIndex((s) => s.includes("written after the emit")),
    );
    const statements = await run((ctx) =>
      runCaseCommand(ctx, caseCommands.decide, {
        projectId,
        caseId,
        body: { requirement_id: "budget", outcome: "Approve" },
      }),
    );
    // The events lock is the last advisory lock; the decider's inbox lock comes before it.
    const lock = statements.findLastIndex((s) => s.includes("pg_advisory_xact_lock"));
    const lastDecisionsRead = statements.findLastIndex((s) => s.includes("FROM decisions d"));
    const lastEvidenceRead = statements.findLastIndex((s) => s.includes("FROM evidence e"));
    expect(lock).toBeGreaterThan(-1);
    expect(lastDecisionsRead).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(lastDecisionsRead);
    expect(lock).toBeGreaterThan(lastEvidenceRead);
    // Only event writes follow the lock: the inserts, a system event's switch to the System Actor
    // in a savepoint (asActor), the notify, and COMMIT.
    const eventWrite =
      /INSERT INTO events|pg_notify|^(savepoint|release savepoint) sp\d+$|^SELECT (current_setting|set_config)\(\$1(, \$2, true)?\)( AS id)?$|^commit$/;
    expect(
      statements.slice(lock + 1).every((s) => eventWrite.test(s.trim())),
      statements.slice(lock + 1).join("\n"),
    ).toBe(true);
  });

  it("reads one inbox page of 25 cases in a bounded number of statements", async () => {
    for (let n = 0; n < 25; n++) await h.startPurchase({ amount: "10", vendor: `Inbox ${n}` });
    const statements: string[] = [];
    const page = await runInContext(
      h.deps,
      h.caller("requester"),
      { auditSubject: { kind: "operation", detail: {} } },
      (ctx) => {
        return listAssignments.handler(
          { ...ctx, tx: recordStatements(ctx.tx, statements) },
          { mine: true, sort: "created", direction: "asc", limit: 25 },
        );
      },
    );
    expect(new Set(page.items.map((a) => a.case_id)).size).toBe(25);
    // The page, its count and requirement names, the Organization's names, then each table of its
    // cases once for the whole page; only each case's eligibility and Policies are read a case
    // (DECISIONS.md, My work reads its page's cases together).
    expect(statements.length).toBeLessThanOrEqual(30 + 2 * 25);
    // The Organization's names are read once, not once a case.
    expect(statements.filter((s) => /FROM actors\b/.test(s))).toHaveLength(1);
  });

  it("reads a page's cases together exactly as it reads each one alone", async () => {
    const started = await h.startPurchase({ amount: "10", vendor: "Together started" });
    const submitted = await smallSubmitted();
    const decided = await h.purchaseToApproval({ vendor: "Together decided" });
    await h.run("create-comment", "reviewer", { case_id: decided.case.id, body: "Looks fine." });
    const ids = [started.case.id, submitted, decided.case.id];
    const { together, alone } = await h.inContext("approver", async (ctx) => {
      const many = await loadCases(ctx, ids);
      const loaded = ids.map((id) => many.get(id) as LoadedCase);
      const each: LoadedCase[] = [];
      const facts = [];
      for (const caseId of ids) {
        const one = await loadCase(ctx, { caseId });
        each.push(one);
        facts.push(await caseFacts(ctx.tx, one));
      }
      return {
        together: { loaded, facts: await caseFactsOf(ctx.tx, loaded) },
        alone: { loaded: each, facts },
      };
    });
    expect(together.loaded.map((l) => l.row.id)).toEqual(ids);
    expect(together.loaded[2]?.state.decisions.length).toBeGreaterThan(0);
    expect(together.loaded[2]?.state.evidence.length).toBeGreaterThan(0);
    expect(together).toEqual(alone);
  });

  it("says what a submission is checked for on its Assignment, and nothing on a review or with checks off", async () => {
    const started = await h.startPurchase({ amount: "10", vendor: "Checked" });
    const read = async (requirementId: string) => {
      const [row] = await openRows(started.case.id, requirementId);
      return h.run<{ checks: { check_id: string; name: string }[]; checked_for: string | null }>(
        "get-assignment",
        "admin",
        { assignment_id: row?.id },
      );
    };
    expect(await read("documents")).toMatchObject({
      checks: [
        { check_id: "vendor-on-quote", name: "Vendor on quote" },
        { check_id: "quote-amount", name: "Quoted amount" },
      ],
      checked_for: "What you submit is checked for: Vendor on quote and Quoted amount.",
    });
    await h.run("update-organization-settings", "admin", { checks_ceiling: "off" });
    try {
      expect(await read("documents")).toMatchObject({ checks: [], checked_for: null });
    } finally {
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }
    await h.bindQuoteAndJustification(started.case.id);
    await h.drain();
    await h.decide("requester", started.case.id, "documents", "Submit");
    expect(await read("budget")).toMatchObject({ checks: [], checked_for: null });
  });

  it("lists a Case by assignee as the inbox does: a pool of a Role the person holds counts", async () => {
    const caseId = await smallSubmitted();
    expect((await openRows(caseId)).map((r) => [r.requirement_id, r.assignee_role])).toEqual([
      ["budget", "Finance"],
    ]);
    expect(
      (await listCases("reviewer", { assignee_actor_id: "me" })).items.map((c) => c.id),
    ).toContain(caseId);
    expect(
      (await listCases("approver", { assignee_actor_id: "me" })).items.map((c) => c.id),
    ).not.toContain(caseId);
    expect(
      (await listCases("admin", { assignee_actor_id: h.people.reviewer.id })).items.map(
        (c) => c.id,
      ),
    ).toContain(caseId);
    expect((await mine("reviewer")).map((a) => a.requirement_id)).toContain("budget");
  });

  it("shows a pool only to those who may act on it: a requester who also approves does not see their own Case's approval", async () => {
    await h.grantRole("requester", "Approver");
    const caseId = (await h.purchaseToApproval()).case.id;
    const [approval] = await openRows(caseId, "approval");
    if (!approval) throw new Error("no approval pool");
    expect((await mine("requester")).map((a) => a.id)).not.toContain(approval.id);
    expect(
      (await listCases("requester", { assignee_actor_id: "me" })).items.map((c) => c.id),
    ).not.toContain(caseId);
    expect((await mine("approver")).map((a) => a.id)).toContain(approval.id);
    expect(
      (await listCases("approver", { assignee_actor_id: "me" })).items.map((c) => c.id),
    ).toContain(caseId);
    expect(isClean(await report(caseId))).toBe(true);
  });

  it("names the Policy versions each Decision cited on the Case page", async () => {
    const caseId = await smallSubmitted();
    await h.decide("reviewer", caseId, "budget", "Approve");
    const detail = await h.run<Detail>("get-case", "requester", {
      project_id: projectId,
      case_id: caseId,
    });
    const budget = detail.decisions.find((d) => d.requirement_id === "budget");
    expect(budget?.policy_version_ids).toHaveLength(1);
    expect(budget?.policy_versions).toEqual([
      {
        policy_version_id: budget?.policy_version_ids[0],
        policy_id: expect.any(String),
        policy_name: "Procurement policy",
        citation: "Procurement policy, section 3",
        version_number: 1,
        effective_from: "2024-01-01",
        text: "Procurement policy, section 3, version 1",
      },
    ]);
  });

  it("calls the caller you in the Case's explanations, and a read as of an instant names everyone", async () => {
    const caseId = await smallSubmitted();
    await h.decide("reviewer", caseId, "budget", "Approve");
    const budget = async (person: Person, asOf?: Date) =>
      (
        await h.run<Detail>("get-case", person, {
          project_id: projectId,
          case_id: caseId,
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).evaluation.requirements.find((r) => r.id === "budget")?.explanation;
    expect(await budget("reviewer")).toMatch(/^You chose Approve on /);
    expect(await budget("requester")).toMatch(/^Rowan Reviewer chose Approve on /);
    expect(await budget("reviewer", h.clock.now())).toMatch(/^Rowan Reviewer chose Approve on /);
  });

  it("list-assignments orders by the moved deadline across pages, those without one last", async () => {
    // Each case's Budget review deadline moved: to 3, none, 1, none, and 2 hours away. The rows keep
    // the deadline as asked, 72 hours after they opened; the list reads their Requirement's.
    const now = h.clock.now().getTime();
    const ids: string[] = [];
    for (const hours of [3, null, 1, null, 2]) {
      const [pool] = await openRows(await smallSubmitted(), "budget");
      if (!pool) throw new Error("no budget pool");
      ids.push(pool.id);
      const due = hours === null ? null : new Date(now + hours * 3_600_000);
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE case_requirements SET due_at = ${due}
               WHERE id = (SELECT case_requirement_id FROM assignments WHERE id = ${pool.id})`,
        ),
      );
    }
    const pages = await h.runAll<Page<Row & { due_at: string | null }>>(
      "list-assignments",
      "reviewer",
      { mine: true, sort: "due", limit: 2 },
    );
    expect(pages.length).toBeGreaterThan(1);
    const seen = pages.flatMap((p) => p.items).filter((r) => ids.includes(r.id));
    expect(seen.map((r) => r.id)).toEqual([ids[2], ids[4], ids[0], ids[1], ids[3]]);
    expect(seen[0]?.due_at).toBe(new Date(now + 3_600_000).toISOString());
    const stored = await h.sql("admin", (tx) =>
      rows<{ due_at: Date }>(tx, sql`SELECT due_at FROM assignments WHERE id = ${ids[2]}`),
    );
    expect(stored[0]?.due_at.getTime()).toBeGreaterThan(now + 71 * 3_600_000);
  });

  it("list-assignments marks due soon an open assignment due within 48 hours, not one overdue", async () => {
    // Budget review deadlines a minute inside 48 hours, a minute past them, a minute gone, and none.
    const now = h.clock.now().getTime();
    const cases: [number | null, boolean, boolean][] = [
      [48 * 60 - 1, true, false],
      [48 * 60 + 1, false, false],
      [-1, false, true],
      [null, false, false],
    ];
    const ids: string[] = [];
    for (const [minutes] of cases) {
      const [pool] = await openRows(await smallSubmitted(), "budget");
      if (!pool) throw new Error("no budget pool");
      ids.push(pool.id);
      const due = minutes === null ? null : new Date(now + minutes * MINUTE);
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE case_requirements SET due_at = ${due}
               WHERE id = (SELECT case_requirement_id FROM assignments WHERE id = ${pool.id})`,
        ),
      );
    }
    const listed = (
      await h.runAll<Page<Row & { due_soon: boolean; overdue: boolean }>>(
        "list-assignments",
        "reviewer",
        { mine: true },
      )
    ).flatMap((p) => p.items);
    expect(
      ids.map((id) => {
        const row = listed.find((r) => r.id === id);
        return [row?.due_soon, row?.overdue];
      }),
    ).toEqual(cases.map(([, soon, overdue]) => [soon, overdue]));
  });

  it("refuses a cursor from another list or another order", async () => {
    const created = await h.run<Page<Row>>("list-assignments", "admin", { limit: 1 });
    const due = await h.run<Page<Row>>("list-assignments", "admin", { limit: 1, sort: "due" });
    expect(created.next_cursor).not.toBeNull();
    const someCase = (await listCases("admin", { limit: 1 })).items[0]?.id;
    for (const [operation, input] of [
      ["list-assignments", { cursor: due.next_cursor }],
      ["list-assignments", { cursor: created.next_cursor, sort: "due" }],
      [
        "get-case-history",
        { project_id: projectId, case_id: someCase, cursor: created.next_cursor },
      ],
      ["list-views", { project_id: projectId, cursor: created.next_cursor }],
    ] as const) {
      await expect(h.run(operation, "admin", input), operation).rejects.toSatisfy((e) =>
        isServiceError(e, "invalid"),
      );
    }
  });

  it("answers a tampered cursor whose instant is out of range as not valid", async () => {
    // One case at least, so a cursor from before every instant has a row after it.
    await h.startPurchase({ amount: "10", vendor: "Cursor" });
    const cursor = (k: string[]) =>
      Buffer.from(JSON.stringify({ s: "list-cases:none:updated:asc", k })).toString("base64url");
    for (const micros of ["-999999999999999999", "9999999999999999999", "1.5"]) {
      await expect(
        h.run("list-cases", "admin", {
          project_id: projectId,
          sort: "updated",
          cursor: cursor([micros, uuidv7()]),
        }),
      ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    }
    // The largest and smallest values the cursor takes are instants Postgres holds.
    for (const [micros, items] of [
      ["999999999999999999", 0],
      ["-99999999999999999", 1],
    ] as const) {
      const page = await h.run<Page<CaseListItem>>("list-cases", "admin", {
        project_id: projectId,
        sort: "updated",
        limit: 1,
        cursor: cursor([micros, uuidv7()]),
      });
      expect(page.items).toHaveLength(items);
    }
    // A text key holding NUL, which `text` cannot hold, is not valid either.
    const nul = Buffer.from(JSON.stringify({ s: "list-views", k: ["\u0000", uuidv7()] }));
    await expect(
      h.run("list-views", "admin", { project_id: projectId, cursor: nul.toString("base64url") }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  describe("the Case list and the evaluation", () => {
    let parallelProcessId: string;

    beforeAll(async () => {
      const definition: ProcessDefinition = {
        ...purchaseRequestTemplate.process.definition,
        name: "Parallel purchase",
        stages: [
          { id: "intake", name: "Intake", requirements: ["documents"], completesAt: "submitted" },
          {
            id: "finance",
            name: "Finance",
            requirements: ["budget"],
            entersWhen: "submitted",
            completesAt: "budgeted",
          },
          {
            id: "counsel",
            name: "Counsel",
            requirements: ["legal"],
            entersWhen: "submitted",
            completesAt: "cleared",
          },
          {
            id: "decision",
            name: "Decision",
            requirements: ["approval"],
            entersWhen: "reviewed",
            completesAt: "approved",
          },
        ],
        milestones: [
          { id: "submitted", name: "Submitted", requires: ["documents"] },
          { id: "budgeted", name: "Budgeted", requires: ["budget"] },
          { id: "cleared", name: "Cleared", requires: ["legal"] },
          { id: "reviewed", name: "Reviewed", requires: ["documents", "budget", "legal"] },
          { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
        ],
      };
      const process = await h.run<{ id: string }>("create-process", "admin", {
        project_id: projectId,
        object_id: objectId,
        name: "Parallel purchase",
        slug: "parallel-purchase",
      });
      await h.run("save-process-version", "admin", {
        project_id: projectId,
        process_id: process.id,
        definition,
      });
      parallelProcessId = process.id;
    });

    const startIn = async (processId: string, vendor: string, amount = "30000") =>
      (await h.startPurchase({ amount, vendor, reason: "Needed.", processId })).case.id;

    it("summarises active Stages, open Requirements, and overdue as the evaluation reads them", async () => {
      // Parallel Stages, both active once the documents are in.
      const parallel = await startIn(parallelProcessId, "Parallel");
      await h.bindQuoteAndJustification(parallel);
      await h.drain();
      await h.decide("requester", parallel, "documents", "Submit");
      // A Requirement added by command, and one waived.
      const added = (await h.submittedPurchase({ vendor: "Added" })).id;
      await h.run("add-requirement", "admin", {
        project_id: projectId,
        case_id: added,
        reason: "Security review needed.",
        requirement: {
          id: "security",
          name: "Security review",
          kind: "review",
          dependsOn: ["documents"],
          satisfiedBy: { any: true },
          assignment: { role: "Legal" },
        },
      });
      await h.run("waive-requirement", "admin", {
        project_id: projectId,
        case_id: added,
        requirement_id: "legal",
        reason: "Counsel reviewed the vendor last month.",
      });
      // A Case that ended.
      const ended = (await h.submittedPurchase({ vendor: "Ended" })).id;
      await h.run("close-case", "admin", {
        project_id: projectId,
        case_id: ended,
        reason: "Withdrawn.",
      });
      // Budget review satisfied, then awaiting reconfirmation once the quote it cited is replaced:
      // the projection stores it as satisfied, and the evaluation reads it as still to be worked.
      const reconfirming = (await h.startPurchase({ amount: "30000", vendor: "Reconfirm" })).case
        .id;
      const quote = await h.seedDocument({
        name: "Quote",
        typeSlug: "quote",
        projectId,
        versions: 2,
      });
      const justification = await h.seedDocument({
        name: "Justification",
        typeSlug: "justification",
        projectId,
      });
      const bind = (versionId: string | undefined) =>
        h.run("add-evidence", "requester", {
          project_id: projectId,
          case_id: reconfirming,
          kind: "document",
          document_version_id: versionId,
          requirement_id: "documents",
        });
      await bind(quote.versionIds[0]);
      await bind(justification.versionIds[0]);
      await h.drain();
      await h.decide("requester", reconfirming, "documents", "Submit");
      await h.decide("reviewer", reconfirming, "budget", "Approve");
      await bind(quote.versionIds[1]);
      // The submission cited the quote too, so it is reconfirmed first.
      const { decisions } = await h.run<{ decisions: { id: string; requirement_id: string }[] }>(
        "get-case",
        "admin",
        { project_id: projectId, case_id: reconfirming },
      );
      await h.run("reconfirm", "requester", {
        project_id: projectId,
        case_id: reconfirming,
        decision_id: decisions.find((d) => d.requirement_id === "documents")?.id,
      });
      // Past Budget review's deadline.
      h.clock.advance(73 * 60 * MINUTE);
      const reread = await h.run<Detail>("get-case", "admin", {
        project_id: projectId,
        case_id: reconfirming,
      });
      expect(
        reread.evaluation.requirements.filter((r) => r.overdue).map((r) => [r.id, r.status]),
      ).toEqual([["budget", "needs_reconfirmation"]]);
      const listed = await listCases("admin");
      expect(listed.items.find((c) => c.id === reconfirming)?.summary.overdue).toBe(true);
      for (const caseId of [parallel, added, ended, reconfirming]) {
        const row = listed.items.find((c) => c.id === caseId);
        const detail = await h.run<Detail>("get-case", "admin", {
          project_id: projectId,
          case_id: caseId,
        });
        // A Case that ended has nothing active, open, or overdue in the list.
        const running = detail.case.final_state === null;
        const expected = {
          active_stages: running
            ? detail.evaluation.stages.filter((s) => s.status === "active").map((s) => s.id)
            : [],
          open_requirements: running
            ? detail.evaluation.requirements
                .filter((r) => r.status === "open" || r.status === "needs_reconfirmation")
                .map((r) => r.id)
            : [],
          overdue: running && detail.evaluation.requirements.some((r) => r.overdue),
        };
        expect(
          {
            active_stages: row?.summary.active_stages.map((s) => s.id),
            open_requirements: row?.summary.open_requirements.map((r) => r.id),
            overdue: row?.summary.overdue,
          },
          caseId,
        ).toEqual(expected);
        expect(
          (await listCases("admin", { overdue: true })).items.some((c) => c.id === caseId),
          `${caseId} overdue filter`,
        ).toBe(expected.overdue);
      }
      const parallelRow = listed.items.find((c) => c.id === parallel);
      expect(parallelRow?.summary.active_stages.map((s) => s.id)).toEqual(["finance", "counsel"]);
      expect(parallelRow?.summary.overdue).toBe(true);
      // The reconfirmation is its only work past due, and the list keeps it as the flag does: now
      // and as of now, it groups under overdue, sorts first by due, and is an open Requirement.
      for (const asOf of [{}, { as_of: h.clock.now().toISOString() }]) {
        const grouped = await h.run<Page<CaseListItem> & { group_keys: Record<string, string> }>(
          "list-cases",
          "admin",
          { project_id: projectId, limit: 200, group: "timeliness", ...asOf },
        );
        expect(grouped.group_keys[reconfirming], "timeliness").toBe("overdue");
        const due = (await listCases("admin", { sort: "due", direction: "asc", ...asOf })).items;
        const reconfirmingAt = due.findIndex((c) => c.id === reconfirming);
        expect(
          due.slice(reconfirmingAt + 1).filter((c) => c.summary.overdue),
          "sorted by due",
        ).toEqual([]);
        const budget = await listCases("admin", {
          filter: { field: "open_requirement", op: "any_of", value: ["budget"] },
          ...asOf,
        });
        expect(
          budget.items.map((c) => c.id),
          "open_requirement",
        ).toContain(reconfirming);
      }
    });

    it("keeps each group whole across pages: by Process, every row once", async () => {
      let last = "";
      for (let i = 0; i < 30; i++) {
        await startIn(parallelProcessId, `P${i}`, "10");
        last = (await h.startPurchase({ amount: "10", vendor: `Q${i}` })).case.id;
      }
      await h.run("close-case", "admin", {
        project_id: projectId,
        case_id: last,
        reason: "Withdrawn.",
      });
      const all = await listCases("admin", { limit: 200 });
      const seen = (
        await h.runAll<Page<CaseListItem>>("list-cases", "admin", {
          project_id: projectId,
          group: "process",
          sort: "updated",
          direction: "desc",
          limit: 25,
        })
      ).flatMap((p) => p.items);
      expect(seen.map((c) => c.id).sort()).toEqual(all.items.map((c) => c.id).sort());
      expect(new Set(seen.map((c) => c.id)).size).toBe(seen.length);
      // Each Process's rows are contiguous, the Processes by name.
      const runs = seen
        .map((c) => c.process_name)
        .filter((name, i, names) => name !== names[i - 1]);
      expect(runs).toEqual([...new Set(runs)].sort());
      expect(runs).toEqual(expect.arrayContaining(["Parallel purchase", "Purchase request"]));
      // By final state, active first.
      const byState = await listCases("admin", { group: "final_state" });
      const states = byState.items.map((c) => c.final_state ?? "active");
      expect(states.filter((s, i) => s !== states[i - 1])).toEqual(["active", "closed"]);
    });
  });
});
