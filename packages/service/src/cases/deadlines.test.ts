import { addCalendar, formatDate, noDeadlineUntil, noticeLead, parseDay } from "@ofrecord/engine";
import type {
  AssignmentListItem,
  CaseDetail,
  HistoryEntryPublic,
  ProcessDefinition,
} from "@ofrecord/schemas";
import type { getProcessHealth } from "@ofrecord/schemas/contracts/processes";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { buildBundle } from "../audit-package/bundle.ts";
import { timelineSentences } from "../audit-package/html.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { projectionReport } from "./projections.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * Deadlines from a fact and escalation through the service (docs/process-definition.md,
 * Deadlines; docs/case-model.md, Execution core): Budget review is due 6 months after the
 * record's Audit accepted and escalates to the Approver role 48 hours after it is overdue; Legal
 * review is due an hour after it opens, and Approval's Return sends it back.
 */
describe.skipIf(!hasDatabase())("deadlines and escalation", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;

  const admin = <T>(query: SQL) => h.sql("admin", (tx) => rows<T>(tx, query));
  const read = (caseId: string) =>
    h.run<CaseDetail>("get-case", "admin", { project_id: projectId, case_id: caseId });
  const budgetOf = async (caseId: string) =>
    (await read(caseId)).evaluation.requirements.find((r) => r.id === "budget");
  const history = async (caseId: string) =>
    (
      await h.run<{ items: HistoryEntryPublic[] }>("get-case-history", "admin", {
        project_id: projectId,
        case_id: caseId,
        limit: 100,
      })
    ).items;
  /** The day `days` from the clock, less 6 months, so a deadline 6 months after it is `days` away. */
  const acceptedFor = (days: number) => {
    const at = new Date(h.clock.now().getTime() + days * DAY);
    at.setUTCMonth(at.getUTCMonth() - 6);
    return at.toISOString().slice(0, 10);
  };
  const accept = async (recordId: string, day: string | null) => {
    await h.run("update-record", "requester", { record_id: recordId, values: { accepted: day } });
    await h.drain();
  };
  const deadlineJobs = (caseId: string) =>
    admin<{ kind: string; run_at: Date; completed_at: Date | null }>(
      sql`SELECT payload->>'kind' AS kind, run_at, completed_at FROM jobs WHERE kind = 'deadline' AND payload->>'case_id' = ${caseId} ORDER BY run_at, key`,
    );
  const overdueEvents = (caseId: string, requirementId = "budget") =>
    admin<{ payload: { requirement_id: string; due_at: string } }>(
      sql`SELECT payload FROM events WHERE type = 'assignment.overdue' AND case_id = ${caseId}
           AND payload->>'requirement_id' = ${requirementId} ORDER BY sequence`,
    );
  const openRows = (caseId: string, requirementId: string) =>
    admin<{ assignee_actor_id: string | null; assignee_role: string | null; due_at: Date | null }>(
      sql`SELECT a.assignee_actor_id, a.assignee_role, a.due_at FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE a.case_id = ${caseId} AND cr.requirement_id = ${requirementId} AND a.status = 'open' ORDER BY a.assignee_role`,
    );
  /** How many cases process health counts overdue on a requirement. */
  const healthOverdue = async (requirementId: string) =>
    (
      await h.run<z.output<typeof getProcessHealth.output>>("get-process-health", "admin", {
        project_id: projectId,
        process_id: processId,
      })
    ).totals.requirements.find((r) => r.requirement_id === requirementId)?.overdue;
  const day = (dueOn: string | undefined) => formatDate(parseDay(dueOn) as Date);
  /** The first line of each notice sent to `person` about the case `vendor` names, since `from`. */
  /** A notice's first line about Budget review, in the engine's words, which its own test pins. */
  const lead = (kind: "assigned" | "overdue", escalated = false) =>
    noticeLead(kind, { requirement: "Budget review", caseNumber: 1, escalated })[0];
  const ESCALATED = lead("assigned", true);
  const WAITING = lead("assigned");
  const OVERDUE = lead("overdue");
  const leads = async (person: "reviewer" | "approver", vendor: string, from = 0) =>
    (await h.mailTo(person))
      .slice(from)
      .filter((m) => m.text.includes(vendor))
      .map((m) => m.text.split("\n")[0]);

  beforeAll(async () => {
    h = await createHarness();
    const purchase = await h.installPurchaseRequest();
    ({ projectId, processId } = purchase);
    await h.run("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Audit accepted",
      slug: "accepted",
      type: "date",
    });
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map(
          ({ deadlineHours: _, deadlineBusinessDays: __, ...r }) =>
            r.id === "budget"
              ? {
                  ...r,
                  deadlineFrom: { fact: "accepted", months: 6 },
                  escalation: { afterHours: 48, to: { role: "Approver" } },
                }
              : r.id === "legal"
                ? { ...r, deadlineHours: 1 }
                : r.id === "approval"
                  ? {
                      ...r,
                      outcomes: r.outcomes?.map((o) =>
                        o.name === "Return" ? { ...o, returns: ["documents", "legal"] } : o,
                      ),
                    }
                  : r,
        ),
      },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("a record change that moves only a deadline records it and queues a new deadline job, and a decision after it stands", async () => {
    const c = await h.submittedPurchase({ vendor: "Moves" });
    const unset = await budgetOf(c.id);
    expect(unset?.dueAt ?? null).toBeNull();
    expect(unset?.dueSentence).toBe(noDeadlineUntil("Audit accepted"));
    const accepted = acceptedFor(10);
    await accept(c.record_id, accepted);
    const set = await budgetOf(c.id);
    // The fact's own day is named beside the date it gives (wave 5 fixes, X-N14).
    expect(set?.dueSentence).toBe(
      `It is due on ${day(set?.dueOn)}, 6 months after Audit accepted (${day(accepted)}).`,
    );
    await accept(c.record_id, acceptedFor(20));
    const moved = await budgetOf(c.id);
    const sentences = (await history(c.id))
      .filter((e) => e.command === "reevaluate")
      .map((e) => e.sentence);
    expect(sentences).toEqual([
      `The requirements were rechecked after Audit accepted changed. Budget review is now due on ${day(set?.dueOn)}.`,
      `The requirements were rechecked after Audit accepted changed. Budget review is now due on ${day(moved?.dueOn)}, not ${day(set?.dueOn)}.`,
    ]);
    // The Audit package's timeline prints the same sentences.
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId: c.id, projectId, asOf: h.clock.now() }),
    );
    const timeline = [...timelineSentences(bundle).values()].map((t) => t.sentence);
    expect(timeline).toEqual(expect.arrayContaining(sentences));
    const [stored] = await admin<{ due_at: Date }>(
      sql`SELECT due_at FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = 'budget'`,
    );
    expect(stored?.due_at.toISOString()).toBe(moved?.dueAt);
    const pending = (await deadlineJobs(c.id)).filter((j) => j.completed_at === null);
    const due = (r: typeof set) => new Date(r?.dueAt as string).getTime();
    // Moving the deadline queues new due and escalate jobs, each to run at its instant.
    expect(pending.map((j) => [j.kind, j.run_at.getTime()])).toEqual(
      expect.arrayContaining([
        ["due", due(set)],
        ["due", due(moved)],
        ["escalate", due(set) + 48 * HOUR],
        ["escalate", due(moved) + 48 * HOUR],
      ]),
    );
    // Flagged, never enforced: past the deadline the decision is recorded, with the deadline then.
    h.clock.set(new Date(due(moved) + HOUR));
    await h.drain();
    expect((await overdueEvents(c.id)).map((e) => e.payload)).toMatchObject([
      { requirement_id: "budget", due_at: moved?.dueAt },
    ]);
    await h.decide("reviewer", c.id, "budget", "Approve");
    const [decision] = await admin<{ due_at_snapshot: Date }>(
      sql`SELECT d.due_at_snapshot FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
           WHERE d.case_id = ${c.id} AND cr.requirement_id = 'budget'`,
    );
    expect(decision?.due_at_snapshot.toISOString()).toBe(moved?.dueAt);
  });

  it("an old deadline job does nothing", async () => {
    const c = await h.submittedPurchase({ vendor: "Later" });
    await accept(c.record_id, acceptedFor(5));
    const first = await budgetOf(c.id);
    await accept(c.record_id, acceptedFor(15));
    const later = await budgetOf(c.id);
    h.clock.set(new Date(new Date(first?.dueAt as string).getTime() + HOUR));
    await h.drain();
    expect(await overdueEvents(c.id)).toEqual([]);
    h.clock.set(new Date(new Date(later?.dueAt as string).getTime() + HOUR));
    await h.drain();
    expect((await overdueEvents(c.id)).map((e) => e.payload.due_at)).toEqual([later?.dueAt]);
  });

  it("a requirement awaiting reconfirmation is told overdue, whether it began before its deadline or after", async () => {
    const reconfirm = async (c: { record_id: string }) => {
      await h.run("update-record", "requester", {
        record_id: c.record_id,
        values: { amount: { amount: "40000", currency: "USD" } },
      });
      await h.drain();
    };
    const early = await h.submittedPurchase({ vendor: "Reconfirm" });
    const late = await h.submittedPurchase({ vendor: "Reconfirm late" });
    for (const c of [early, late]) await h.decide("reviewer", c.id, "legal", "Approve");
    await reconfirm(early);
    const legal = (await read(early.id)).evaluation.requirements.find((r) => r.id === "legal");
    expect(legal?.status).toBe("needs_reconfirmation");
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect((await overdueEvents(early.id, "legal")).map((e) => e.payload)).toMatchObject([
      { requirement_id: "legal", due_at: legal?.dueAt },
    ]);
    // Decided before its deadline, its job found nothing to say; a fact change after it does.
    expect(await overdueEvents(late.id, "legal")).toEqual([]);
    await reconfirm(late);
    await h.drain();
    expect(await overdueEvents(late.id, "legal")).toHaveLength(1);
  });

  it("a return past the deadline tells the requirement it reopened that it is overdue", async () => {
    const c = await h.submittedPurchase({ vendor: "Returned late" });
    for (const id of ["budget", "legal"]) await h.decide("reviewer", c.id, id, "Approve");
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect(await overdueEvents(c.id, "legal")).toEqual([]);
    await h.decide("approver", c.id, "approval", "Return", { rationale: "Recheck the terms." });
    await h.drain();
    await h.drain();
    expect(await overdueEvents(c.id, "legal")).toHaveLength(1);
  });

  it("the escalate job opens one assignment and sends one assigned notice", async () => {
    const c = await h.submittedPurchase({ vendor: "Escalates" });
    await accept(c.record_id, acceptedFor(1));
    const budget = await budgetOf(c.id);
    const entries = (await history(c.id)).length;
    const told = (await h.mailTo("approver")).length;
    h.clock.set(new Date(new Date(budget?.dueAt as string).getTime() + 48 * HOUR + 60_000));
    // The first pass runs the jobs, which queue the notice; the second sends it.
    await h.drain();
    await h.drain();
    expect(await openRows(c.id, "budget")).toEqual([
      {
        assignee_actor_id: null,
        assignee_role: "Approver",
        due_at: new Date(budget?.dueAt as string),
      },
      // Opened before Audit accepted was set, the pool keeps the deadline it was asked under: none.
      { assignee_actor_id: null, assignee_role: "Finance", due_at: null },
    ]);
    const created = await admin<{ payload: { requirement_id: string } }>(
      sql`SELECT payload FROM events WHERE type = 'assignment.created' AND case_id = ${c.id} AND occurred_at > ${budget?.dueAt}`,
    );
    expect(created.map((e) => e.payload.requirement_id)).toEqual(["budget"]);
    expect(await leads("approver", "Escalates", told)).toEqual([ESCALATED]);
    // It changes no status and writes no history entry.
    expect((await history(c.id)).length).toBe(entries);
    expect((await budgetOf(c.id))?.status).toBe("open");
    const why = (
      await h.run<CaseDetail>("get-case", "approver", { project_id: projectId, case_id: c.id })
    ).evaluation.requirements.find((r) => r.id === "budget")?.whyYouMayAct;
    expect(why).toMatch(/^This requirement was escalated to you on /);
    // The case list's row names the escalation's pool beside the policy's.
    const listed = await h.run<{
      items: { id: string; summary: { open_requirements: { id: string; waiting_on: string }[] } }[];
    }>("list-cases", "admin", { project_id: projectId });
    const row = listed.items.find((i) => i.id === c.id);
    expect(row?.summary.open_requirements.find((r) => r.id === "budget")?.waiting_on).toBe(
      "waiting on anyone with the Approver or Finance role",
    );
  });

  it("the escalate job gives the rows the live path gave, before and after the escalation", async () => {
    const live = await h.submittedPurchase({ vendor: "Live" });
    const repaired = await h.submittedPurchase({ vendor: "Repaired" });
    for (const c of [live, repaired]) await accept(c.record_id, acceptedFor(1));
    const nothingToDo = async (caseId: string) => {
      const report = await h.sql("admin", (tx) =>
        projectionReport(tx, { caseId, now: h.clock.now() }),
      );
      expect(report.assignments).toEqual({ opened: [], updated: [], closed: [] });
    };
    for (const c of [live, repaired]) await nothingToDo(c.id);
    const budget = await budgetOf(live.id);
    h.clock.set(new Date(new Date(budget?.dueAt as string).getTime() + 49 * HOUR));
    // The live path: a command after the escalation reconciles the rows before the job runs.
    await h.decide("reviewer", live.id, "legal", "Approve");
    await h.drain();
    const shape = async (caseId: string) =>
      (await openRows(caseId, "budget")).map((r) => [r.assignee_actor_id, r.assignee_role]);
    expect(await shape(live.id)).toEqual([
      [null, "Approver"],
      [null, "Finance"],
    ]);
    expect(await shape(repaired.id)).toEqual(await shape(live.id));
    for (const c of [live, repaired]) await nothingToDo(c.id);
  });

  it("health counts a fact deadline overdue", async () => {
    const before = await healthOverdue("budget");
    const c = await h.submittedPurchase({ vendor: "Past" });
    await accept(c.record_id, acceptedFor(-3));
    expect((await budgetOf(c.id))?.overdue).toBe(true);
    expect(await healthOverdue("budget")).toBe((before ?? 0) + 1);
  });

  it("My work names the day a fact deadline falls on, as its sentence does, not the next day in UTC", async () => {
    const c = await h.submittedPurchase({ vendor: "Named day" });
    await accept(c.record_id, acceptedFor(5));
    const budget = await budgetOf(c.id);
    const { items } = await h.run<{ items: AssignmentListItem[] }>("list-assignments", "reviewer", {
      mine: true,
      case_id: c.id,
    });
    const row = items.find((a) => a.requirement_id === "budget");
    expect(row?.due_on).toBe(budget?.dueOn);
    expect(row?.due_sentence).toContain(day(row?.due_on ?? undefined));
    // The instant is the midnight that ends the day, the next day's date in UTC.
    expect(row?.due_at).toBe(addCalendar(parseDay(row?.due_on) as Date, 0, 1).toISOString());
    // A deadline that is an instant, an hour after Legal review opens, names no day of its own.
    const legal = await h.run<{ items: AssignmentListItem[] }>("list-assignments", "admin", {
      case_id: c.id,
      requirement_name: "Legal review",
    });
    expect(legal.items[0]?.due_at).not.toBeNull();
    expect(legal.items[0]?.due_on).toBeNull();
  });

  it("a fact set to a day long past asks the escalation once and tells the policy's people it is overdue", async () => {
    const c = await h.submittedPurchase({ vendor: "Long past" });
    await accept(c.record_id, acceptedFor(-10));
    await h.drain();
    expect(await leads("approver", "Long past")).toEqual([ESCALATED]);
    expect((await leads("reviewer", "Long past")).filter((l) => l?.startsWith("Budget"))).toEqual([
      WAITING,
      OVERDUE,
    ]);
  });

  it("a person who holds the policy's role and the escalation's is asked once", async () => {
    await h.grantRole("approver", "Finance");
    // Someone holding the Approver role alone, so the escalation opens its pool.
    await h.addMember("lea", "Lea Approver", "Approver");
    const c = await h.submittedPurchase({ vendor: "Both roles" });
    await accept(c.record_id, acceptedFor(-10));
    await h.drain();
    expect((await openRows(c.id, "budget")).map((r) => r.assignee_role)).toEqual([
      "Approver",
      "Finance",
    ]);
    const mine = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "approver", { mine: true })
    ).items.filter((a) => a.case_id === c.id && a.requirement_id === "budget");
    expect(mine).toHaveLength(1);
    expect((await leads("approver", "Both roles")).filter((l) => l?.startsWith("Budget"))).toEqual([
      WAITING,
      OVERDUE,
    ]);
    const budget = (
      await h.run<CaseDetail>("get-case", "approver", { project_id: projectId, case_id: c.id })
    ).evaluation.requirements.find((r) => r.id === "budget");
    expect(budget?.eligible.filter((id) => id === h.people.approver.id)).toHaveLength(1);
    expect(budget?.whyYouMayAct).toMatch(/^You hold the Finance role/);
    await h.revokeGrants("approver", { role: "Finance" });
  });

  it("a repair tells someone newly able to act that an escalation's pool escalated, though the fallback names its role too", async () => {
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const save = (definition: ProcessDefinition) =>
      h.run("save-process-version", "admin", {
        project_id: projectId,
        process_id: processId,
        definition,
      });
    // Budget review escalates to Approver, and its fallback names Approver too, so a guess from
    // Role names cannot tell the escalation's pool from the fallback's.
    await save({
      ...current_version.definition,
      requirements: current_version.definition.requirements.map((r) =>
        r.id === "budget" ? { ...r, fallback: { role: "Approver" } } : r,
      ),
    });
    await h.revokeGrants("approver", { role: "Approver" });
    // Someone holding Approver, so the escalation opens its pool.
    await h.addMember("esme", "Esme Approver", "Approver");
    try {
      const c = await h.submittedPurchase({ vendor: "Shared role" });
      await accept(c.record_id, acceptedFor(-10));
      await h.drain();
      expect((await openRows(c.id, "budget")).map((r) => r.assignee_role)).toContain("Approver");
      // Granted Approver once it escalated, the approver is told by the grant's repair, in the
      // words of the engine's via: escalated.
      await h.grantRole("approver", "Approver");
      expect(
        (await leads("approver", "Shared role")).filter((l) => l?.startsWith("Budget")),
      ).toEqual([ESCALATED]);
    } finally {
      await h.grantRole("approver", "Approver");
      await save(current_version.definition);
    }
  });

  /**
   * Budget review escalating to its own policy's Role, Finance, for `run`, then as before: the
   * reassignment to the reviewer alone leaves the approver, granted Finance, to the escalation.
   */
  const escalatingToFinance = async (run: () => Promise<void>) => {
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const save = (definition: ProcessDefinition) =>
      h.run("save-process-version", "admin", {
        project_id: projectId,
        process_id: processId,
        definition,
      });
    await save({
      ...current_version.definition,
      requirements: current_version.definition.requirements.map((r) =>
        r.id === "budget" ? { ...r, escalation: { afterHours: 48, to: { role: "Finance" } } } : r,
      ),
    });
    try {
      await run();
    } finally {
      await h.revokeGrants("approver", { role: "Finance" });
      await save(current_version.definition);
    }
  };
  const reassignedToReviewer = async (vendor: string) => {
    const c = await h.submittedPurchase({ vendor });
    await h.run("reassign", "admin", {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "budget",
      assignee_actor_ids: [h.people.reviewer.id],
    });
    return c;
  };

  it("an escalation to the policy's own Role tells a holder the reassignment left out that it was escalated to them", async () => {
    await escalatingToFinance(async () => {
      await h.grantRole("approver", "Finance");
      const c = await reassignedToReviewer("Left out");
      await accept(c.record_id, acceptedFor(-10));
      await h.drain();
      expect((await leads("approver", "Left out")).filter((l) => l?.startsWith("Budget"))).toEqual([
        ESCALATED,
      ]);
    });
  });

  it("a repair tells a policy holder whom a reassignment left out that the escalation to the policy's own Role asks them", async () => {
    await escalatingToFinance(async () => {
      const c = await reassignedToReviewer("Granted later");
      await accept(c.record_id, acceptedFor(-10));
      await h.drain();
      // Granted Finance once it escalated: the grant's repair tells the approver.
      await h.grantRole("approver", "Finance");
      await h.drain();
      expect(
        (await leads("approver", "Granted later")).filter((l) => l?.startsWith("Budget")),
      ).toEqual([ESCALATED]);
    });
  });

  it("a requirement blocked at the start, which opens no Assignment, still has its deadline job", async () => {
    const { case: c } = await h.startPurchase({ amount: "30000", vendor: "Deployed" });
    const legal = (await read(c.id)).evaluation.requirements.find((r) => r.id === "legal");
    expect(legal?.status).toBe("blocked");
    expect((await deadlineJobs(c.id)).map((j) => [j.kind, j.run_at.toISOString()])).toEqual([
      ["due", legal?.dueAt],
    ]);
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect(await overdueEvents(c.id, "legal")).toHaveLength(1);
  });

  it("the opens job records the opening once, opening the assignment and sending its notice, under two timers", async () => {
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...current_version.definition,
        requirements: current_version.definition.requirements.map((r) =>
          r.id === "budget" ? { ...r, opensFrom: { fact: "accepted", months: 5 } } : r,
        ),
      },
    });
    // A case started before its fact is set opens Budget review at start, and the fact holds it no more.
    const first = await h.submittedPurchase({ vendor: "Opens later" });
    await accept(first.record_id, acceptedFor(40));
    expect((await budgetOf(first.id))?.status).toBe("open");
    // On the same record, a case started now waits for the day, due in 40 days, a month after.
    const { case: c } = await h.startPurchase<{ case: { id: string } }>({
      amount: "30000",
      item: "Opens later",
      vendor: "Opens later",
      recordId: first.record_id,
    });
    await h.bindQuoteAndJustification(c.id);
    await h.decide("requester", c.id, "documents", "Submit");
    const opensAt = addCalendar(parseDay(acceptedFor(40)) as Date, 5, 0);
    expect((await budgetOf(c.id))?.explanation).toBe(
      `Budget review waits for ${formatDate(opensAt)}.`,
    );
    expect(await openRows(c.id, "budget")).toEqual([]);
    // Moved a day earlier, the day has two timers; both fire, and it opens once.
    await accept(first.record_id, acceptedFor(39));
    const entries = (await history(c.id)).length;
    const budgetLeads = async () =>
      (await leads("reviewer", "Opens later")).filter((l) => l?.startsWith("Budget"));
    const told = (await budgetLeads()).length;
    h.clock.set(new Date(opensAt.getTime() + 60_000));
    await h.drain();
    await h.drain();
    expect(
      await admin(sql`SELECT completed_at FROM jobs WHERE key LIKE ${`opens:${c.id}:%`}`),
    ).toEqual([{ completed_at: expect.any(Date) }, { completed_at: expect.any(Date) }]);
    expect((await openRows(c.id, "budget")).map((r) => r.assignee_role)).toEqual(["Finance"]);
    // The first case's Budget review, open since its start, is reminded as the clock moves on.
    const fresh = (await budgetLeads()).slice(told).filter((l) => !l?.includes("still waiting"));
    expect(fresh).toEqual([WAITING]);
    expect((await budgetOf(c.id))?.status).toBe("open");
    const after = await history(c.id);
    expect(after.length).toBe(entries + 1);
    expect(after.map((e) => e.sentence)).toContain("Budget review opened.");
  });

  it("a deadline a reopening moved fires once, and the one before it never", async () => {
    const c = await h.submittedPurchase({ vendor: "Reopened" });
    await h.decide("reviewer", c.id, "legal", "Approve");
    h.clock.advance(HOUR / 2);
    await h.run("reopen-requirement", "admin", {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "legal",
      reason: "Numbers changed.",
    });
    const jobs = await admin<{ due_at: string }>(
      sql`SELECT payload->>'due_at' AS due_at FROM jobs WHERE kind = 'deadline' AND payload->>'kind' = 'due'
           AND payload->>'case_id' = ${c.id}
           AND payload->>'case_requirement_id' IN (SELECT id::text FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = 'legal')
          ORDER BY created_at`,
    );
    expect(jobs).toHaveLength(2);
    h.clock.advance(3 * HOUR);
    await h.drain();
    expect((await overdueEvents(c.id, "legal")).map((e) => e.payload.due_at)).toEqual([
      jobs[1]?.due_at,
    ]);
  });
});
