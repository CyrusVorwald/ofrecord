import type { InboxRow } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

const HOUR = 3_600_000;

/**
 * "Remind me" about a case (wave 7, IW-7): one reminder per case and person, theirs alone, moved by
 * setting another and removed by cancelling; at its time a notice lands in their Inbox alone, once,
 * never by email, and viewing the case does not read it.
 */
describe.skipIf(!hasDatabase())("remind me", () => {
  let h: Harness;
  let caseId = "";
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase({ vendor: "Reminded" })).id;
  });
  afterAll(async () => {
    await h.close();
  });

  type Page = { items: InboxRow[]; next_cursor: string | null };
  const body = () => ({ project_id: h.organization.projectId, case_id: caseId });
  const later = (hours: number) => new Date(h.clock.now().getTime() + hours * HOUR).toISOString();
  const mine = async (person: "reviewer" | "approver" = "reviewer") =>
    (
      await h.run<{ items: { case_id: string; remind_at: string }[] }>(
        "list-my-reminders",
        person,
        {},
      )
    ).items;
  const selfReminders = async () =>
    (await h.runAll<Page>("list-inbox", "reviewer", {}))
      .flatMap((p) => p.items)
      .flatMap((r) => [r.main, ...r.others])
      .filter((n) => n.kind === "self_reminder");
  const stored = () =>
    h.sql("system", (tx) =>
      rows<{ kind: string; drop_reason: string | null; sent_at: Date | null }>(
        tx,
        sql`SELECT kind, drop_reason, sent_at FROM notifications WHERE case_id = ${caseId} AND kind = 'self_reminder'`,
      ),
    );

  it("sets, moves, and cancels the caller's reminder, saying the time it had", async () => {
    const first = later(2);
    const set = await h.run<{ remind_at: string; previous: string | null }>(
      "remind-me",
      "reviewer",
      { ...body(), at: first },
    );
    expect(set).toMatchObject({ remind_at: first, previous: null });
    const moved = later(3);
    expect(
      await h.run<{ previous: string | null }>("remind-me", "reviewer", { ...body(), at: moved }),
    ).toMatchObject({ remind_at: moved, previous: first });
    expect(await mine()).toEqual([expect.objectContaining({ case_id: caseId, remind_at: moved })]);
    // Another person sees none of it.
    expect(await mine("approver")).toEqual([]);
    expect(await h.run("cancel-reminder", "reviewer", body())).toMatchObject({
      remind_at: null,
      previous: moved,
    });
    expect(await mine()).toEqual([]);
  });

  it("refuses a time that has passed or is more than a year on", async () => {
    expect((await failure(h.run("remind-me", "reviewer", { ...body(), at: later(-1) }))).code).toBe(
      "invalid",
    );
    expect(
      (await failure(h.run("remind-me", "reviewer", { ...body(), at: later(24 * 400) }))).code,
    ).toBe("invalid");
  });

  it("lands in the Inbox once at its time, by no email, and a viewing of the case leaves it unread", async () => {
    // A reminder moved away never comes at its old time.
    await h.run("remind-me", "reviewer", { ...body(), at: later(1) });
    await h.run("remind-me", "reviewer", { ...body(), at: later(5) });
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect(await selfReminders()).toEqual([]);
    h.clock.advance(4 * HOUR);
    await h.drain();
    const told = await selfReminders();
    expect(told).toHaveLength(1);
    expect(told[0]?.reason).toBe("You asked to be reminded about this case.");
    expect(await stored()).toEqual([
      { kind: "self_reminder", drop_reason: "inbox_only", sent_at: null },
    ]);
    expect(await mine()).toEqual([]);
    await h.run("mark-case-read", "reviewer", {
      ...body(),
      read_through: h.clock.now().toISOString(),
    });
    const row = (await h.runAll<Page>("list-inbox", "reviewer", {}))
      .flatMap((p) => p.items)
      .find((r) => r.id === `case:${caseId}`);
    expect(row?.unread).toBe(true);
  });

  it("does not come once cancelled", async () => {
    await h.run("remind-me", "reviewer", { ...body(), at: later(1) });
    await h.run("cancel-reminder", "reviewer", body());
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect(await selfReminders()).toHaveLength(1);
  });
});
