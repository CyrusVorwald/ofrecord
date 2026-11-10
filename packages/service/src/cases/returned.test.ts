import { pausedSentence, pausedWaiting } from "@ofrecord/engine";
import type { CaseDetail, InboxRow, ProcessDefinition, ReturnedItem } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type Person,
  type PurchaseRequest,
  readOneByOne,
} from "../testing/harness.ts";

const DAY = 86_400_000;

/**
 * A Return pauses the returning requirement's deadline until what it returned is back (owner
 * decision 2026-10-21; docs/process-definition.md, Deadlines), the case stays in the returner's My
 * work under "Waiting on the requester" (`list-returned`), and the Inbox says where each ask
 * stands beside the event it names (wave 7, IW-1).
 */
describe.skipIf(!hasDatabase())("a return's paused deadline", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  const approvalOf = async (caseId: string, id = "approval") =>
    (
      await h.run<CaseDetail>("get-case", "admin", {
        project_id: h.organization.projectId,
        case_id: caseId,
      })
    ).evaluation.requirements.find((r) => r.id === id);
  const returned = (person: Person) =>
    h.run<{ items: ReturnedItem[] }>("list-returned", person, {});
  const approvalRow = async (caseId: string) =>
    (
      await h.sql("admin", (tx) =>
        rows<{ paused_at: Date | null; no_one_able_since: Date | null }>(
          tx,
          sql`SELECT paused_at, no_one_able_since FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'approval'`,
        ),
      )
    )[0];
  const pausedAt = async (caseId: string) => (await approvalRow(caseId))?.paused_at;
  const overdueEvents = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM events WHERE type = 'assignment.overdue' AND case_id = ${caseId} AND payload->>'requirement_id' = 'approval'`,
      ),
    );
  type Page = { items: InboxRow[]; next_cursor: string | null };
  /** The assigned notice about `requirementId` on the case's row, with where its ask stands now. */
  const askOf = async (person: Person, caseId: string, requirementId: string) => {
    const pages = await h.runAll<Page>("list-inbox", person, {});
    const row = pages.flatMap((p) => p.items).find((r) => r.id === `case:${caseId}`);
    const notice = [row?.main, ...(row?.others ?? [])].find(
      (n) => n?.requirement?.id === requirementId && n.kind === "assigned",
    );
    if (!notice) return undefined;
    const { standings } = await h.run<{
      standings: Record<string, { state: string; sentence: string | null }>;
    }>("list-inbox-standings", person, { notice_ids: [notice.id] });
    return { reason: notice.reason, standing: standings[notice.id] };
  };

  it("pauses while the requester holds it, lists it for the returner, and moves the deadline once it is back", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Paused" })).case;
    await h.drain();
    const before = await approvalOf(c.id);
    expect(before?.dueAt).toBeDefined();
    await h.decide("approver", c.id, "approval", "Return", { rationale: "The quote is old." });
    await h.drain();

    // The Return sent Quote back, so the pause waits for it to be resubmitted.
    const pause = { waitingFor: [{ id: "documents", name: "Quote", kind: "submission" as const }] };
    const paused = await approvalOf(c.id);
    expect(paused).toMatchObject({
      status: "blocked",
      overdue: false,
      dueAt: before?.dueAt,
      dueSentence: pausedSentence(pause),
    });
    expect(paused?.pausedSince).toBeDefined();
    expect(await pausedAt(c.id)).toBeInstanceOf(Date);
    // Paused is held, not stuck: no one is told no one can act on it (CL-1).
    expect((await approvalRow(c.id))?.no_one_able_since).toBeNull();

    // The approver's My work keeps it; nobody else's does.
    expect((await returned("approver")).items).toEqual([
      expect.objectContaining({
        case_id: c.id,
        requirement_id: "approval",
        requirement_name: "Approval",
        waiting: pausedWaiting(pause),
        waiting_on: "requester",
        due_sentence: paused?.dueSentence,
      }),
    ]);
    expect((await returned("admin")).items.some((i) => i.case_id === c.id)).toBe(false);

    // The approver's Inbox names the event and says what the ask waits for.
    expect(await askOf("approver", c.id, "approval")).toMatchObject({
      reason: "Approval was assigned to you.",
      standing: {
        state: "waiting",
        sentence: pausedWaiting(pause),
      },
    });

    // Past the old deadline while paused, the deadline job tells no one.
    h.clock.advance(20 * DAY);
    await h.drain();
    expect(await overdueEvents(c.id)).toEqual([]);
    expect((await approvalOf(c.id))?.overdue).toBe(false);

    // Back: the deadline moves later by the days the requester held it, and the pause ends.
    await h.bindQuoteAndJustification(c.id);
    await h.decide("requester", c.id, "documents", "Submit");
    await h.drain();
    const back = await approvalOf(c.id);
    expect(back?.pausedSince).toBeUndefined();
    expect(new Date(back?.dueAt ?? 0).getTime()).toBeGreaterThanOrEqual(
      new Date(before?.dueAt ?? 0).getTime() + 20 * DAY,
    );
    expect(await pausedAt(c.id)).toBeNull();
    expect((await returned("approver")).items.some((i) => i.case_id === c.id)).toBe(false);
    // Once the reviews stand again, the approval waits on the approver in My work once more.
    for (const id of ["budget", "legal"]) {
      const r = (await approvalOf(c.id, id))?.status;
      if (r !== "satisfied") await h.decide("reviewer", c.id, id, "Approve");
    }
    const work = await h.run<{ items: { case_id: string; requirement_id: string }[] }>(
      "list-assignments",
      "approver",
      { mine: true, case_id: c.id },
    );
    expect(work.items.map((a) => a.requirement_id)).toEqual(["approval"]);
  });

  it("pages what the returner returned, one row a page, oldest return first (quality schemas A-16)", async () => {
    const made: string[] = [];
    for (const vendor of ["Paged one", "Paged two"]) {
      const c = (await h.purchaseToApproval({ vendor })).case;
      await h.decide("approver", c.id, "approval", "Return", { rationale: "The quote is old." });
      made.push(c.id);
      h.clock.advance(1_000);
    }
    await h.drain();
    const read = await readOneByOne<ReturnedItem>(h, "list-returned", "approver");
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
    expect(read.whole.map((i) => i.case_id).filter((id) => made.includes(id))).toEqual(made);
  });

  it("lists a case whose only past-due work a Return paused as not overdue, as its flag reads it", async () => {
    const ids = { project_id: h.organization.projectId, process_id: purchase.processId };
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      ids,
    );
    // Only Approval has a deadline, so the one it pauses is the case's only one.
    await h.run("save-process-version", "admin", {
      ...ids,
      definition: {
        ...current_version.definition,
        requirements: current_version.definition.requirements.map(
          ({ deadlineHours: _, deadlineBusinessDays: __, ...r }) =>
            r.id === "approval" ? { ...r, deadlineHours: 24 } : r,
        ),
      },
    });
    try {
      const c = (await h.purchaseToApproval({ vendor: "Paused only" })).case;
      await h.decide("approver", c.id, "approval", "Return", { rationale: "The quote is old." });
      await h.drain();
      h.clock.advance(20 * DAY);
      const grouped = await h.run<{
        items: { id: string; summary: { overdue: boolean } }[];
        group_keys: Record<string, string>;
      }>("list-cases", "admin", {
        project_id: h.organization.projectId,
        group: "timeliness",
        limit: 200,
      });
      expect(grouped.items.find((i) => i.id === c.id)?.summary.overdue).toBe(false);
      expect(grouped.group_keys[c.id]).toBe("not_due");
    } finally {
      await h.run("save-process-version", "admin", {
        ...ids,
        definition: current_version.definition,
      });
    }
  });

  it("says an ask no longer waits once it was decided", async () => {
    const c = await h.submittedPurchase({ vendor: "Decided" });
    expect(await askOf("reviewer", c.id, "budget")).toMatchObject({
      standing: { state: "waiting_on_you", sentence: null },
    });
    await h.decide("reviewer", c.id, "budget", "Approve");
    expect(await askOf("reviewer", c.id, "budget")).toMatchObject({
      reason: "Budget review was assigned to you.",
      standing: { state: "done", sentence: "No longer waiting on you." },
    });
  });
});
