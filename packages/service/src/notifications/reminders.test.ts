import type { Refusal } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

const HOUR = 3_600_000;

/** The refusal a command answered with, or undefined for any other error. */
const refusedAs = (e: unknown) =>
  isServiceError(e, "refused") ? (e.details.refusal as Refusal) : undefined;

/**
 * Reminders (docs/process-definition.md, Reminders): three numbers and a cap, the Organization's
 * default here, each reminder told to the people asked, counted on the Assignment, and recorded as
 * the case event `assignment.reminded`; none past the cap, none once decided, and no outcome on
 * timeout.
 */
describe.skipIf(!hasDatabase())("reminders", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.run("update-organization-settings", "admin", {
      reminders: { first_after_days: 1, every_days: 1, warn_before_days: 0, max: 2 },
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  const budgetOf = async (caseId: string) =>
    (
      await h.sql("admin", (tx) =>
        rows<{ id: string; reminders_sent: number; reminders_max: number; status: string }>(
          tx,
          sql`SELECT a.id, a.reminders_sent, a.reminders_max, a.status FROM assignments a
                JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = ${caseId} AND cr.requirement_id = 'budget'
               ORDER BY a.created_at`,
        ),
      )
    )[0];
  const reminded = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{ payload: Record<string, unknown> }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'assignment.reminded' AND case_id = ${caseId} ORDER BY sequence`,
      ),
    );
  const noticesTo = (caseId: string, actorId: string) =>
    h.sql("system", (tx) =>
      rows<{ kind: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT kind, detail FROM notifications WHERE case_id = ${caseId} AND actor_id = ${actorId} AND kind IN ('reminder', 'due_soon') ORDER BY created_at`,
      ),
    );

  it("reminds the people asked, each one an event, up to the cap, and decides nothing", async () => {
    const c = await h.submittedPurchase();
    expect(await budgetOf(c.id)).toMatchObject({ reminders_sent: 0, reminders_max: 2 });
    for (let day = 0; day < 4; day++) {
      h.clock.advance(24 * HOUR);
      await h.drain();
    }
    const budget = await budgetOf(c.id);
    expect(budget).toMatchObject({ reminders_sent: 2, reminders_max: 2, status: "open" });
    const events = (await reminded(c.id)).filter((e) => e.payload.requirement_id === "budget");
    expect(events.map((e) => [e.payload.number, e.payload.max, e.payload.warning])).toEqual([
      [1, 2, false],
      [2, 2, false],
    ]);
    const told = await noticesTo(c.id, h.people.reviewer.id);
    expect(told.filter((n) => n.kind === "reminder").length).toBeGreaterThanOrEqual(2);
    // Past its deadline the review is overdue, and still open: no deadline decides it.
    const detail = await h.run<{
      evaluation: { requirements: { id: string; status: string; overdue: boolean }[] };
    }>("get-case", "admin", { project_id: h.organization.projectId, case_id: c.id });
    expect(detail.evaluation.requirements.find((r) => r.id === "budget")).toMatchObject({
      status: "open",
      overdue: true,
    });
  });

  it("lets a person remind once a day, a pool by its role, apart from the scheduled reminders (CL-3)", async () => {
    await h.run("update-organization-settings", "admin", {
      reminders: { first_after_days: 5, every_days: 5, warn_before_days: 0, max: 1 },
    });
    // The settings the other tests here start from, put back however this one ends.
    onTestFinished(async () => {
      await h.run("update-organization-settings", "admin", {
        reminders: { first_after_days: 1, every_days: 1, warn_before_days: 0, max: 2 },
      });
    });
    const c = await h.submittedPurchase();
    const body = { project_id: h.organization.projectId, case_id: c.id, requirement_id: "budget" };
    // The dry run names the pool by its Role, never its members, and writes nothing.
    const dry = await h.run<{ dry_run: true; confirmation: string }>("remind", "admin", body, {
      dryRun: true,
    });
    expect(dry.confirmation).toBe(
      "Reminding the Finance role about Budget review sends a notice now.",
    );
    // Someone who neither started the case nor manages assignments may not.
    await expect(h.run("remind", "approver", body)).rejects.toSatisfy(
      (e) => refusedAs(e)?.code === "remind-not-allowed",
    );
    const done = await h.run<{ history_id: string }>("remind", "requester", body);
    const [entry] = await h.sql("admin", (tx) =>
      rows<{ command: string; authority: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT command, authority, detail FROM case_history WHERE id = ${done.history_id}`,
      ),
    );
    expect(entry).toMatchObject({
      command: "remind",
      authority: "project.read",
      detail: { reminded: { actor_ids: [], roles: ["Finance"] } },
    });
    // No reader learns who holds the Role: the history every case reader, the audit package,
    // and the case.command_applied webhook carry, and the event itself.
    const reviewer = h.people.reviewer.id;
    const history = await h.run<{ items: { command: string; sentence: string }[] }>(
      "get-case-history",
      "requester",
      { project_id: h.organization.projectId, case_id: c.id },
    );
    const said = history.items.find((i) => i.command === "remind");
    expect(said?.sentence).toBe(
      "You reminded the Finance role about Budget review through the API.",
    );
    expect(JSON.stringify(history)).not.toMatch(new RegExp(`${reviewer}|Rowan Reviewer`));
    const applied = await h.sql("admin", (tx) =>
      rows<{ payload: unknown }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'case.command_applied' AND case_id = ${c.id} AND payload->>'command' = 'remind'`,
      ),
    );
    expect(applied).toHaveLength(1);
    expect(JSON.stringify(applied)).not.toMatch(new RegExp(`${reviewer}|Rowan Reviewer`));
    // The members are told, each in a notice that names who reminded them.
    const told = await noticesTo(c.id, reviewer);
    expect(told).toEqual([
      expect.objectContaining({
        kind: "reminder",
        detail: { by_actor_id: h.people.requester.id },
      }),
    ]);
    // Apart from the scheduled reminders: no event of theirs, no count against their cap.
    expect(await reminded(c.id)).toEqual([]);
    expect(await budgetOf(c.id)).toMatchObject({ reminders_sent: 0, status: "open" });
    // Once a day for each person: a second today is refused; another person may; tomorrow, again.
    await expect(h.run("remind", "requester", body)).rejects.toSatisfy(
      (e) => refusedAs(e)?.code === "remind-too-soon",
    );
    await h.run("remind", "admin", body);
    h.clock.advance(25 * HOUR);
    await h.run("remind", "requester", body);
  });

  it("records exactly whom it tells, never the person reminding, and refuses reminding only yourself (CL-3)", async () => {
    const { admin, reviewer } = h.people;
    await h.grantRole("admin", "Finance");
    const c = await h.submittedPurchase();
    const body = { project_id: h.organization.projectId, case_id: c.id, requirement_id: "budget" };
    const told = (id: string) =>
      noticesTo(c.id, id).then((n) => n.filter((x) => x.kind === "reminder"));
    const remindedIn = async (historyId: string) =>
      (
        await h.sql("admin", (tx) =>
          rows<{ detail: Record<string, unknown> }>(
            tx,
            sql`SELECT detail FROM case_history WHERE id = ${historyId}`,
          ),
        )
      )[0]?.detail.reminded;
    const remindAsAdmin = async () => {
      const dry = await h.run<{ confirmation: string }>("remind", "admin", body, { dryRun: true });
      const done = await h.run<{ history_id: string }>("remind", "admin", body);
      h.clock.advance(25 * HOUR);
      return { confirmation: dry.confirmation, reminded: await remindedIn(done.history_id) };
    };
    // A pool they are in is named by its Role, and tells its other members, never them.
    expect(await remindAsAdmin()).toEqual({
      confirmation: "Reminding the Finance role about Budget review sends a notice now.",
      reminded: { actor_ids: [], roles: ["Finance"] },
    });
    expect(await told(reviewer.id)).toHaveLength(1);
    expect(await told(admin.id)).toEqual([]);
    // Named beside another, the other is told and named, and they are neither.
    const reassign = (ids: string[]) =>
      h.run("reassign", "admin", { ...body, assignee_actor_ids: ids });
    await reassign([admin.id, reviewer.id]);
    expect(await remindAsAdmin()).toEqual({
      confirmation: "Reminding Rowan Reviewer about Budget review sends a notice now.",
      reminded: { actor_ids: [reviewer.id], roles: [] },
    });
    expect(await told(reviewer.id)).toHaveLength(2);
    expect(await told(admin.id)).toEqual([]);
    // Waiting on them alone, it says so plainly, and records and tells no one.
    await reassign([admin.id]);
    await expect(h.run("remind", "admin", body)).rejects.toSatisfy(
      (e) =>
        refusedAs(e)?.message ===
        "Budget review waits only on you, so there is no one else to remind.",
    );
    expect(await told(admin.id)).toEqual([]);
    await h.revokeGrants("admin", { role: "Finance" });
  });

  it("never tells a named person the requirement no longer waits on, though their assignment is still open (K-5)", async () => {
    const { approver, reviewer } = h.people;
    await h.grantRole("approver", "Finance");
    const c = await h.submittedPurchase();
    const body = { project_id: h.organization.projectId, case_id: c.id, requirement_id: "budget" };
    await h.run("reassign", "admin", { ...body, assignee_actor_ids: [approver.id, reviewer.id] });
    // The approver loses Finance; their named assignment stays open until the repair runs.
    const finance = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT g.id FROM role_grants g JOIN roles r ON r.id = g.role_id
             WHERE g.member_id = ${h.people.approver.memberId} AND r.name = 'Finance' AND g.revoked_at IS NULL`,
      ),
    );
    for (const g of finance) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    const done = await h.run<{ history_id: string }>("remind", "admin", body);
    const entry = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM case_history WHERE id = ${done.history_id}`,
      ),
    );
    expect(entry[0]?.detail.reminded).toEqual({ actor_ids: [reviewer.id], roles: [] });
    const toldOf = async (actorId: string) =>
      (await noticesTo(c.id, actorId)).filter((n) => n.kind === "reminder");
    expect(await toldOf(reviewer.id)).toHaveLength(1);
    expect(await toldOf(approver.id)).toEqual([]);
    h.clock.advance(25 * HOUR);
    await h.drain();
  });

  it("stops once the requirement is decided", async () => {
    const c = await h.submittedPurchase();
    await h.decide("reviewer", c.id, "budget", "Approve");
    h.clock.advance(3 * 24 * HOUR);
    await h.drain();
    expect((await reminded(c.id)).filter((e) => e.payload.requirement_id === "budget")).toEqual([]);
  });

  it("warns before the deadline with a due-soon notice, under the cap the assignment opened with", async () => {
    const before = await h.run<{ reminders: unknown }>("get-organization-settings", "admin", {});
    expect(before.reminders).toEqual({
      first_after_days: 1,
      every_days: 1,
      warn_before_days: 0,
      max: 2,
    });
    await h.run("update-organization-settings", "admin", {
      reminders: { first_after_days: 2, every_days: 2, warn_before_days: 1, max: 3 },
    });
    const c = await h.submittedPurchase();
    // Budget review is due 72 hours after it opened: the warning comes on the day before.
    for (let day = 0; day < 3; day++) {
      h.clock.advance(24 * HOUR);
      await h.drain();
    }
    const kinds = (await noticesTo(c.id, h.people.reviewer.id)).map((n) => n.kind);
    expect(kinds).toContain("due_soon");
    const budget = await budgetOf(c.id);
    expect(budget?.reminders_max).toBe(3);
  });

  it("starts the reminders again when a deadline moves later, and sends none twice", async () => {
    await h.run("update-organization-settings", "admin", {
      reminders: { first_after_days: 1, every_days: 2, warn_before_days: 0, max: 10 },
    });
    // Reminders go at 09:00 in the calendar's zone, UTC here: opened after that hour, the fifth
    // day's reminder comes before the deadline 120 hours on, whatever the hour the test runs at.
    const hour = h.clock.now().getUTCHours();
    if (hour < 10) h.clock.advance((10 - hour) * HOUR);
    const c = await h.submittedPurchase();
    const opened = h.clock.now();
    const legal = async () =>
      (await reminded(c.id))
        .filter((e) => e.payload.requirement_id === "legal")
        .map((e) => e.payload.number);
    // Legal review is due at the end of the fifth day, every day a working day: reminders on the
    // first, third, and fifth days, then it is overdue and the chain ends.
    for (let day = 0; day < 6; day++) {
      h.clock.advance(24 * HOUR);
      await h.drain();
    }
    expect(await legal()).toEqual([1, 2, 3]);
    // Three closed days from the day after it opened move its deadline three days later.
    const day = (n: number) =>
      new Date(opened.getTime() + n * 24 * HOUR).toISOString().slice(0, 10);
    await h.run("update-organization-settings", "admin", {
      calendar: {
        time_zone: "UTC",
        working_days: [0, 1, 2, 3, 4, 5, 6],
        holidays: "none",
        closed_days: [day(1), day(2), day(3)],
      },
    });
    await h.run("recompute-deadlines", "admin", {});
    for (let n = 0; n < 4; n++) {
      h.clock.advance(24 * HOUR);
      await h.drain();
    }
    // The chain went on to the new deadline: one more reminder, and none sent twice.
    expect(await legal()).toEqual([1, 2, 3, 4]);
  });
});
