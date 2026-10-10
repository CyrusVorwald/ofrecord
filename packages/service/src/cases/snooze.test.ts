import { uuidv7 } from "@ofrecord/db/ids";
import type { AssignmentListItem, AssignmentSnooze } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * Snoozes (docs/api-surface.md, Assignments and Decisions): a Member hides an open row of their
 * own My work until a time, no one else's list changes, and nothing is silently overdue.
 */
type Page = { items: AssignmentListItem[]; total: number | null; next_cursor: string | null };

const HOUR = 3_600_000;

describe.skipIf(!hasDatabase())("snoozes", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
  });

  const mine = (input: Record<string, unknown> = {}) =>
    h.run<Page>("list-assignments", "reviewer", { mine: true, limit: 25, ...input });
  /** The reviewer's open row for a requirement of a fresh submitted purchase: Budget review is due in 72 hours. */
  async function rowOf(requirementId: "budget" | "legal") {
    const c = await h.submittedPurchase();
    const row = (await h.runAll<Page>("list-assignments", "reviewer", { mine: true }))
      .flatMap((p) => p.items)
      .find((r) => r.case_id === c.id && r.requirement_id === requirementId);
    if (!row) throw new Error(`no ${requirementId} row`);
    return row;
  }
  const ids = (page: Page) => page.items.map((r) => r.id);
  const later = (ms: number) => new Date(h.clock.now().getTime() + ms).toISOString();
  const snooze = (id: string, until: string) =>
    h.run<AssignmentSnooze>("snooze-assignment", "reviewer", { assignment_id: id, until });
  /** The snooze's events as `person` reads them: the reviewer's own, which no one else reads. */
  const snoozeEvents = (id: string, person: "reviewer" | "admin" = "reviewer") =>
    h.sql(person, (tx) =>
      rows<{ type: string }>(
        tx,
        sql`SELECT type FROM events WHERE subject_id = ${id} AND type = 'assignment.snoozed'`,
      ),
    );
  const resurfaceJobs = (id: string) =>
    h.sql("admin", (tx) =>
      rows<{ run_at: Date; completed_at: Date | null }>(
        tx,
        sql`SELECT run_at, completed_at FROM jobs WHERE kind = 'resurface-snooze' AND payload->>'assignment_id' = ${id} ORDER BY run_at`,
      ),
    );

  it("hides the row from the member's own list and its count until the time, and lists it under snoozed", async () => {
    const row = await rowOf("legal");
    const before = await mine();
    const until = later(3 * HOUR);
    expect(await snooze(row.id, until)).toEqual({
      assignment_id: row.id,
      snoozed_until: until,
      at_deadline: false,
    });
    const after = await mine();
    expect(ids(after)).not.toContain(row.id);
    expect(after.total).toBe((before.total ?? 0) - 1);
    const snoozed = await mine({ snoozed: "only" });
    expect(snoozed.items.map((r) => [r.id, r.snoozed_until])).toEqual([[row.id, until]]);
    expect(ids(await mine({ snoozed: "include" }))).toContain(row.id);
    // The case's own list still shows it, and to anyone else it is not snoozed.
    const ofCase = (person: "reviewer" | "admin") =>
      h.run<Page>("list-assignments", person, { case_id: row.case_id });
    expect((await ofCase("reviewer")).items.find((r) => r.id === row.id)?.snoozed_until).toBe(
      until,
    );
    expect((await ofCase("admin")).items.find((r) => r.id === row.id)?.snoozed_until).toBeNull();
    expect(await snoozeEvents(row.id)).toHaveLength(1);
    expect(await snoozeEvents(row.id, "admin")).toEqual([]);
    expect((await resurfaceJobs(row.id)).map((j) => j.run_at.toISOString())).toEqual([until]);
  });

  it("shows it again when the time comes, the job announcing it once to open tabs", async () => {
    const row = await rowOf("legal");
    const first = later(HOUR);
    await snooze(row.id, later(2 * HOUR));
    // Snoozed again sooner: the first job finds the snooze moved and says nothing.
    await snooze(row.id, first);
    expect(await snoozeEvents(row.id)).toHaveLength(2);
    h.clock.advance(HOUR);
    expect(ids(await mine())).toContain(row.id);
    expect(ids(await mine({ snoozed: "only" }))).not.toContain(row.id);
    await h.drain();
    expect(await snoozeEvents(row.id)).toHaveLength(3);
    h.clock.advance(HOUR);
    await h.drain();
    expect(await snoozeEvents(row.id)).toHaveLength(3);
    expect((await resurfaceJobs(row.id)).every((j) => j.completed_at !== null)).toBe(true);
  });

  it("never outlasts the deadline: a later time is moved to it, and an overdue row shows whatever the snooze says", async () => {
    const row = await rowOf("budget");
    expect(row.due_at).not.toBeNull();
    const result = await snooze(row.id, later(100 * HOUR));
    expect(result).toEqual({
      assignment_id: row.id,
      snoozed_until: new Date(row.due_at as string).toISOString(),
      at_deadline: true,
    });
    expect(ids(await mine())).not.toContain(row.id);
    h.clock.advance(73 * HOUR);
    const shown = (await mine()).items.find((r) => r.id === row.id);
    expect(shown?.overdue).toBe(true);
    expect(shown?.snoozed_until).toBeNull();
    // Overdue, it cannot be snoozed.
    await fails(
      snooze(row.id, later(HOUR)),
      "invalid",
      "This is overdue, so it stays in your work.",
    );
  });

  it("refuses a time gone, and a row not waiting on the member", async () => {
    const row = await rowOf("legal");
    await fails(snooze(row.id, later(-1)), "invalid", "Choose a time after now.");
    await fails(
      h.run("snooze-assignment", "approver", { assignment_id: row.id, until: later(HOUR) }),
      "not_found",
      "That assignment is not waiting on you.",
    );
    await fails(
      h.run("unsnooze-assignment", "reviewer", { assignment_id: uuidv7() }),
      "not_found",
      "That assignment was not found.",
    );
  });

  it("unsnoozes at once, and an unsnooze of a row not snoozed changes nothing", async () => {
    const row = await rowOf("legal");
    await snooze(row.id, later(HOUR));
    const unsnooze = () =>
      h.run<AssignmentSnooze>("unsnooze-assignment", "reviewer", { assignment_id: row.id });
    expect(await unsnooze()).toEqual({
      assignment_id: row.id,
      snoozed_until: null,
      at_deadline: false,
    });
    expect(ids(await mine())).toContain(row.id);
    expect(ids(await mine({ snoozed: "only" }))).not.toContain(row.id);
    await unsnooze();
    expect(await snoozeEvents(row.id)).toHaveLength(2);
    // Snoozed again after it was unsnoozed.
    await snooze(row.id, later(HOUR));
    expect(ids(await mine())).not.toContain(row.id);
  });
});
