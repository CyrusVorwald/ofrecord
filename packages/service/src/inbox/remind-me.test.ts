import type { InboxRow } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  readOneByOne,
} from "../testing/harness.ts";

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
    await h?.close();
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

  it("pages the caller's reminders, one row a page, soonest first (quality schemas A-16)", async () => {
    const other = (await h.submittedPurchase({ vendor: "Reminded too" })).id;
    const at = { project_id: h.organization.projectId };
    await h.run("remind-me", "admin", { ...at, case_id: other, at: later(5) });
    await h.run("remind-me", "admin", { ...at, case_id: caseId, at: later(4) });
    const read = await readOneByOne<{ case_id: string }>(h, "list-my-reminders", "admin");
    expect(read.pages).toBeGreaterThan(1);
    expect(read.byOne).toEqual(read.whole);
    expect(read.whole.map((r) => r.case_id)).toEqual([caseId, other]);
    for (const id of [caseId, other])
      await h.run("cancel-reminder", "admin", { ...at, case_id: id });
  });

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

  it("still reminds about a case that ended, as Linear does (review S7)", async () => {
    const ended = (await h.submittedPurchase({ vendor: "Ended" })).id;
    const at = { project_id: h.organization.projectId, case_id: ended };
    await h.run("remind-me", "reviewer", { ...at, at: later(1) });
    await h.run("close-case", "admin", { ...at, reason: "Bought elsewhere." });
    h.clock.advance(2 * HOUR);
    await h.drain();
    const told = (await h.runAll<Page>("list-inbox", "reviewer", {}))
      .flatMap((p) => p.items)
      .find((r) => r.id === `case:${ended}`);
    expect([told?.main, ...(told?.others ?? [])].some((n) => n?.kind === "self_reminder")).toBe(
      true,
    );
  });

  it("counts a reminder the person set in the badge, unlike the automatic ones (review S1)", async () => {
    await h.run("mark-all-inbox-read", "reviewer", {});
    const before = (await h.run<{ unread: number }>("get-inbox-count", "reviewer", {})).unread;
    await h.run("remind-me", "reviewer", { ...body(), at: later(1) });
    h.clock.advance(2 * HOUR);
    await h.drain();
    expect((await h.run<{ unread: number }>("get-inbox-count", "reviewer", {})).unread).toBe(
      before + 1,
    );
  });

  it("tells nothing to someone who can no longer read the case when it comes (review S7)", async () => {
    const theirs = (await h.submittedPurchase({ vendor: "Revoked" })).id;
    const at = { project_id: h.organization.projectId, case_id: theirs };
    await h.run("remind-me", "approver", { ...at, at: later(1) });
    const grants = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT rg.id FROM role_grants rg JOIN members m ON m.id = rg.member_id
             WHERE m.actor_id = ${h.people.approver.id} AND rg.revoked_at IS NULL`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    h.clock.advance(2 * HOUR);
    await h.drain();
    const written = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM notifications WHERE case_id = ${theirs} AND kind = 'self_reminder'`,
      ),
    );
    expect(written).toEqual([]);
  });
});
