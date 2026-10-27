import type { InboxRow } from "@ofrecord/schemas";
import type { InboxReminder as Reminder } from "@ofrecord/schemas/contracts/inbox";
import type { z } from "zod";

type InboxReminder = z.infer<typeof Reminder>;

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

const HOUR = 3_600_000;

/**
 * The automatic reminders folded into one Inbox row (wave 7, IW-2, INB-X3; ADR 0012, amended): each
 * repeats an ask My work already lists, so the person's reminders share one group, which the badge
 * counts once, Done clears whole, and a newer reminder reopens with only itself. A reminder a person
 * sent by hand stays with its case, as a mention does.
 */
describe.skipIf(!hasDatabase())("reminders in the inbox", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    // Reminders go at 09:00 in the calendar's zone, UTC here: start after that hour, so 25 hours on
    // is past the next day's 09:00 whatever the hour the test runs at.
    const hour = h.clock.now().getUTCHours();
    if (hour < 10) h.clock.advance((10 - hour) * HOUR);
    await h.installPurchaseRequest();
    await h.run("update-organization-settings", "admin", {
      reminders: { first_after_days: 1, every_days: 1, warn_before_days: 0, max: 2 },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  type Page = { items: InboxRow[]; next_cursor: string | null; total: number | null };
  const rowsOf = async () =>
    (await h.runAll<Page>("list-inbox", "reviewer", {})).flatMap((p) => p.items);
  const key = () => `reminders:${h.people.reviewer.id}`;
  const count = async () =>
    (await h.run<{ unread: number }>("get-inbox-count", "reviewer", {})).unread;
  const reminders = async () =>
    (await h.run<{ items: InboxReminder[] }>("list-inbox-reminders", "reviewer", {})).items;
  const noticesOf = (row: InboxRow | undefined) => (row ? [row.main, ...row.others] : []);
  /** The case the requester also reminded the reviewer about by hand. */
  let byHand = "";

  it("folds a day's reminders on three cases into one row, which the badge leaves out", async () => {
    const cases = [
      await h.submittedPurchase({ vendor: "Alder" }),
      await h.submittedPurchase({ vendor: "Birch" }),
      await h.submittedPurchase({ vendor: "Cedar" }),
    ];
    byHand = cases[0]?.id ?? "";
    // A person's reminder on the first case names them, so it stays with its case.
    await h.run("remind", "requester", {
      project_id: h.organization.projectId,
      case_id: cases[0]?.id,
      requirement_id: "budget",
    });
    // Every case's own row already read, as a reader who opened what was assigned.
    await h.run("mark-all-inbox-read", "reviewer", {});
    const before = await count();
    h.clock.advance(25 * HOUR);
    await h.drain();

    const all = await rowsOf();
    const folded = all.find((r) => r.id === key());
    expect(folded).toMatchObject({ case: null, unread: true, done: false });
    const told = noticesOf(folded);
    expect(told.every((n) => n.kind === "reminder" && n.actor?.kind !== "member")).toBe(true);
    const asked = new Set(told.map((n) => n.assignment_id));
    expect(asked.size).toBeGreaterThanOrEqual(3);
    // No case's row holds an automatic reminder; the hand-sent one stays with its case.
    for (const row of all.filter((r) => r.id.startsWith("case:")))
      for (const n of noticesOf(row))
        if (n.kind === "reminder") expect(n.actor?.id).toBe(h.people.requester.id);
    expect(
      noticesOf(all.find((r) => r.id === `case:${cases[0]?.id}`)).some(
        (n) => n.kind === "reminder",
      ),
    ).toBe(true);
    // Each reminder names its requirement, though the row is of no case (review S2).
    expect(
      told.every((n) => /^Reminder: (Budget|Legal) review was waiting on you\.$/.test(n.reason)),
    ).toBe(true);
    // The badge leaves the row out: My work already counts every ask it repeats (INB-X3, review S1).
    expect(await count()).toBe(before);
  });

  it("lists the reminders' row under a filter by the process of a case it is about (review S2)", async () => {
    const processId = (await h.installPurchaseRequest()).processId;
    const page = await h.run<Page>("list-inbox", "reviewer", { process_id: processId });
    expect(page.items.map((r) => r.id)).toContain(key());
    const other = await h.run<Page>("list-inbox", "reviewer", {
      process_id: "0190a000-0000-7000-8000-000000000000",
    });
    expect(other.items.map((r) => r.id)).not.toContain(key());
  });

  it("lists the folded reminders one per assignment, as My work lists each, with where it stands", async () => {
    const items = await reminders();
    const folded = (await rowsOf()).find((r) => r.id === key());
    expect(items).toHaveLength(new Set(noticesOf(folded).map((n) => n.assignment_id)).size);
    for (const item of items) {
      expect(item.assignment.status).toBe("open");
      expect(["Budget review", "Legal review"]).toContain(item.assignment.requirement_name);
      expect(item.standing).toEqual({ state: "waiting_on_you", sentence: null });
    }
    // The soonest due first, those with no deadline last (daily walkthrough D-13).
    const dues = items.map((i) => i.assignment.due_at ?? "9999");
    expect(dues).toEqual([...dues].sort());
    // Once decided, its standing says it no longer waits on them.
    const first = items.find((i) => i.assignment.requirement_id === "budget")?.assignment;
    if (!first) throw new Error("no reminder");
    await h.decide("reviewer", first.case_id, "budget", "Approve");
    const after = (await reminders()).find((i) => i.assignment.id === first.id);
    expect(after?.standing).toEqual({ state: "done", sentence: "No longer waiting on you." });
  });

  it("clears every reminder on Done, and a newer reminder reopens the row with only itself", async () => {
    const was = await reminders();
    const decided = was.find((i) => i.standing?.state === "done")?.assignment.id;
    await h.run("mark-inbox-done", "reviewer", { group_keys: [key()] });
    expect((await rowsOf()).find((r) => r.id === key())).toBeUndefined();
    // Every one Done, the pane still reads them all.
    expect(await reminders()).toHaveLength(was.length);
    const done = h.clock.now().getTime();
    h.clock.advance(24 * HOUR);
    await h.drain();
    const back = (await rowsOf()).find((r) => r.id === key());
    expect(back).toMatchObject({ unread: true });
    const told = noticesOf(back);
    expect(told.length).toBeGreaterThan(0);
    // Only the newer reminders, and none about the decided one.
    expect(told.every((n) => new Date(n.created_at).getTime() > done)).toBe(true);
    expect(told.map((n) => n.assignment_id)).not.toContain(decided);
    expect((await reminders()).map((i) => i.notice_id).sort()).toEqual(
      told.map((n) => n.id).sort(),
    );
  });

  it("does not hold a case's row unread for a reminder that is not in it", async () => {
    const item = (await reminders()).find((i) => i.assignment.case_id !== byHand);
    if (!item) throw new Error("no reminder");
    const caseId = item.assignment.case_id;
    await h.run("mark-case-read", "reviewer", {
      project_id: h.organization.projectId,
      case_id: caseId,
      read_through: h.clock.now().toISOString(),
    });
    const row = (await rowsOf()).find((r) => r.id === `case:${caseId}`);
    expect(row?.unread ?? false).toBe(false);
    expect((await rowsOf()).find((r) => r.id === key())?.unread).toBe(true);
  });
});
