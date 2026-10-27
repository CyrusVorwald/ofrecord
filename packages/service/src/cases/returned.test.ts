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
        rows<{ paused_at: Date | null; unattended_since: Date | null }>(
          tx,
          sql`SELECT paused_at, unattended_since FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'approval'`,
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
    // A row the person acted on is Done and leaves the Inbox (daily walkthrough D-12); where its
    // ask stands is still read by the notice's id.
    const id =
      notice?.id ??
      (
        await h.sql(person, (tx) =>
          rows<{ id: string }>(
            tx,
            sql`SELECT n.id FROM notifications n JOIN assignments a ON a.id = n.assignment_id
                  JOIN case_requirements r ON r.id = a.case_requirement_id
                 WHERE n.case_id = ${caseId} AND n.kind = 'assigned' AND r.requirement_id = ${requirementId}
                 ORDER BY n.created_at LIMIT 1`,
          ),
        )
      )[0]?.id;
    if (!id) return undefined;
    const { standings } = await h.run<{
      standings: Record<string, { state: string; sentence: string | null }>;
    }>("list-inbox-standings", person, { notice_ids: [id] });
    return { reason: notice?.reason, listed: row !== undefined, standing: standings[id] };
  };

  it("pauses while the requester holds it, lists it for the returner, and moves the deadline once it is back", async () => {
    const c = (await h.purchaseToApproval({ vendor: "Paused" })).case;
    await h.drain();
    const before = await approvalOf(c.id);
    expect(before?.dueAt).toBeDefined();
    await h.decide("approver", c.id, "approval", "Return", { rationale: "The quote is old." });
    await h.drain();

    const paused = await approvalOf(c.id);
    expect(paused).toMatchObject({
      status: "blocked",
      overdue: false,
      dueAt: before?.dueAt,
      dueSentence: "Its deadline is paused until Quote is resubmitted.",
    });
    expect(paused?.pausedSince).toBeDefined();
    expect(await pausedAt(c.id)).toBeInstanceOf(Date);
    // Paused is held, not stuck: no one is told no one can act on it (CL-1).
    expect((await approvalRow(c.id))?.unattended_since).toBeNull();

    // The approver's My work keeps it; nobody else's does.
    expect((await returned("approver")).items).toEqual([
      expect.objectContaining({
        case_id: c.id,
        requirement_id: "approval",
        requirement_name: "Approval",
        waiting: "Waiting for Quote to be resubmitted.",
        waiting_on: "requester",
        due_sentence: "Its deadline is paused until Quote is resubmitted.",
      }),
    ]);
    expect((await returned("admin")).items.some((i) => i.case_id === c.id)).toBe(false);

    // The approver acted, so their row is Done; where the ask stands says what it waits for.
    expect(await askOf("approver", c.id, "approval")).toMatchObject({
      listed: false,
      standing: {
        state: "waiting",
        sentence: "Waiting for Quote to be resubmitted.",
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
      listed: false,
      standing: { state: "done", sentence: "No longer waiting on you." },
    });
  });
});
