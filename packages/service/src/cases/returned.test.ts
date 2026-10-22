import type { CaseDetail, InboxRow, ReturnedItem } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

const DAY = 86_400_000;

/**
 * A Return pauses the returning requirement's deadline until what it returned is back (owner
 * decision 2026-10-21; docs/process-definition.md, Deadlines), the case stays in the returner's My
 * work under "Waiting on the requester" (`list-returned`), and the Inbox says where each ask
 * stands beside the event it names (wave 7, IW-1).
 */
describe.skipIf(!hasDatabase())("a return's paused deadline", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const approvalOf = async (caseId: string) =>
    (
      await h.run<CaseDetail>("get-case", "admin", {
        project_id: h.organization.projectId,
        case_id: caseId,
      })
    ).evaluation.requirements.find((r) => r.id === "approval");
  const returned = (person: Person) =>
    h.run<{ items: ReturnedItem[] }>("list-returned", person, {});
  const pausedAt = async (caseId: string) =>
    (
      await h.sql("admin", (tx) =>
        rows<{ paused_at: Date | null }>(
          tx,
          sql`SELECT paused_at FROM case_requirements WHERE case_id = ${caseId} AND requirement_id = 'approval'`,
        ),
      )
    )[0]?.paused_at;
  const overdueEvents = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM events WHERE type = 'assignment.overdue' AND case_id = ${caseId} AND payload->>'requirement_id' = 'approval'`,
      ),
    );
  type Page = {
    items: InboxRow[];
    next_cursor: string | null;
    standings: Record<string, { state: string; sentence: string | null }>;
  };
  /** The assigned notice about `requirementId` on the case's row, with where its ask stands. */
  const askOf = async (person: Person, caseId: string, requirementId: string) => {
    const pages = await h.runAll<Page>("list-inbox", person, {});
    const row = pages.flatMap((p) => p.items).find((r) => r.id === `case:${caseId}`);
    const notice = [row?.main, ...(row?.others ?? [])].find(
      (n) => n?.requirement?.id === requirementId && n.kind === "assigned",
    );
    const standing = notice && pages.find((p) => notice.id in p.standings)?.standings[notice.id];
    return notice && { reason: notice.reason, standing };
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
      dueSentence: "Its deadline is paused until Quote and justification is resubmitted.",
    });
    expect(paused?.pausedSince).toBeDefined();
    expect(await pausedAt(c.id)).toBeInstanceOf(Date);

    // The approver's My work keeps it; nobody else's does.
    expect((await returned("approver")).items).toEqual([
      expect.objectContaining({
        case_id: c.id,
        requirement_id: "approval",
        requirement_name: "Approval",
        waiting: "Waiting for Quote and justification to be resubmitted.",
        waiting_on: "requester",
        due_sentence: "Its deadline is paused until Quote and justification is resubmitted.",
      }),
    ]);
    expect((await returned("admin")).items.some((i) => i.case_id === c.id)).toBe(false);

    // The approver's Inbox names the event and says what the ask waits for.
    expect(await askOf("approver", c.id, "approval")).toMatchObject({
      reason: "Approval was assigned to you.",
      standing: {
        state: "waiting",
        sentence: "Waiting for Quote and justification to be resubmitted.",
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
