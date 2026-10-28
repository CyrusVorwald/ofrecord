import { DAY_MS, usFederalHolidays } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { assemblePackage } from "../audit-package/job.ts";
import { rows } from "../session/index.ts";
import { asOwner, createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";
import { statementTextsOf } from "../testing/statements.ts";
import { calendarOf } from "./calendar.ts";

describe.skipIf(!hasDatabase())("organization settings", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ defaults: { checks_ceiling: "require" } });
  });
  afterAll(async () => {
    await h?.close();
  });

  const update = (checks_ceiling: string | null, person: "admin" | "reviewer" = "admin") =>
    h.run("update-organization-settings", person, { checks_ceiling });
  const changes = () => h.auditDetails("settings.changed", h.organization.organizationId);
  const events = () =>
    h.sql("admin", (tx) =>
      rows<{ project_id: string | null; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT project_id, payload FROM events
             WHERE type = 'organization.changed' AND subject_id = ${h.organization.organizationId}`,
      ),
    );

  it("reads the ceiling unset, with what unset means and the ceiling in force, to any member", async () => {
    expect(await h.run("get-organization-settings", "reviewer", {})).toEqual({
      checks_ceiling: null,
      checks_ceiling_default: "require",
      checks_ceiling_profile: "require",
      checks_ceiling_in_force: "require",
      // Made with one (owner, 22 October): the harness's UTC, every day.
      calendar: {
        time_zone: "UTC",
        working_days: [0, 1, 2, 3, 4, 5, 6],
        holidays: "none",
        closed_days: [],
      },
      reminders: null,
      reminders_default: { first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 },
      meetings: {
        capture: null,
        ai: null,
        capture_rules: null,
        notice_text: null,
        acknowledgement: null,
        calendar_reading: null,
        teams_tenant_id: null,
      },
      meetings_default: {
        capture: "transcript",
        ai: "off",
        capture_rules: [
          {
            id: "outside-attendees",
            version: 1,
            name: "People outside your organization",
            when: { outside_attendees: true },
            action: "confirm",
          },
        ],
        notice_text: expect.stringContaining("speech to text by a test script"),
        acknowledgement: "members_click",
        calendar_reading: true,
        teams_tenant_id: null,
      },
      // The test deployment selects no text adapter, so the assistant is off whatever is chosen.
      assistant_enabled: null,
      assistant_enabled_default: true,
      assistant_available: false,
      assistant_in_force: false,
      case_mailbox: null,
      case_mailbox_available: false,
      default_home_view: null,
    });
  });

  it("serializes changes from the first, so each audit entry names the value it replaced", async () => {
    const values = ["off", "advise", "require"];
    await Promise.all(Array.from({ length: 9 }, (_, i) => update(values[i % 3] as string)));
    const entries = (await changes()) as { from: string | null; to: string }[];
    expect(entries[0]?.from).toBeNull();
    for (const [i, e] of entries.entries()) if (i) expect(e.from).toBe(entries[i - 1]?.to);
    await update(null);
  });

  it("needs org.manage to set the ceiling", async () => {
    await fails(update("off", "reviewer"), "not_permitted");
  });

  it("refuses a ceiling above the profile's", async () => {
    await fails(
      update("decide"),
      "checks-ceiling-above-profile",
      "This deployment allows check settings up to require.",
    );
  });

  it("keeps a stored value above a lowered profile, and refuses setting it again", async () => {
    await update("require");
    // The service reads the profile's defaults by reference.
    h.deps.defaults.checks_ceiling = "advise";
    onTestFinished(async () => {
      h.deps.defaults.checks_ceiling = "require";
      await update(null);
    });
    expect(await h.run("get-organization-settings", "admin", {})).toMatchObject({
      checks_ceiling: "require",
      checks_ceiling_in_force: "advise",
    });
    await fails(update("require"), "checks-ceiling-above-profile");
  });

  it("sets and unsets the ceiling, recording each change once, each with its event", async () => {
    const before = (await changes()).length;
    const announced = (await events()).length;
    expect(await update("advise")).toMatchObject({
      checks_ceiling: "advise",
      checks_ceiling_in_force: "advise",
    });
    expect(await update("advise")).toMatchObject({ checks_ceiling: "advise" });
    expect(await update(null)).toMatchObject({
      checks_ceiling: null,
      checks_ceiling_in_force: "require",
    });
    expect((await changes()).slice(before)).toEqual([
      { setting: "checks_ceiling", from: null, to: "advise" },
      { setting: "checks_ceiling", from: "advise", to: null },
    ]);
    // Organization-level, with no payload, as every administration event is.
    expect((await events()).slice(announced)).toEqual([
      { project_id: null, payload: {} },
      { project_id: null, payload: {} },
    ]);
  });

  it("records nothing when a save repeats the reminders, a meeting setting, or the home view", async () => {
    const reminders = { first_after_days: 2, every_days: 3, warn_before_days: 1, max: 4 };
    const meetings = {
      ai: "off",
      capture_rules: [
        {
          id: "outside-ok",
          version: 1,
          name: "Outside",
          when: { outside_attendees: true },
          action: "override",
        },
      ],
    };
    const default_home_view = { kind: "work", id: null };
    const save = () =>
      h.run("update-organization-settings", "admin", { reminders, meetings, default_home_view });
    const before = (await changes()).length;
    await save();
    await save();
    expect((await changes()).slice(before).map((c) => c.setting)).toEqual([
      "reminders",
      "meeting_ai",
      "meeting_capture_rules",
      "default_home_view",
    ]);
    await h.run("update-organization-settings", "admin", {
      reminders: null,
      meetings: { ai: null, capture_rules: null },
      default_home_view: null,
    });
  });

  describe("the working calendar", () => {
    const newYork = {
      time_zone: "America/New_York",
      working_days: [5, 1, 2, 3, 4],
      holidays: "us_federal",
    };
    const setCalendar = (calendar: unknown, person: "admin" | "reviewer" = "admin") =>
      h.run("update-organization-settings", person, { calendar });

    it("is set when the organization is made, changed by an owner, stored in order, audited once, and leaves the ceiling", async () => {
      const before = (await changes()).length;
      // The client names deadline days in the calendar's zone, which whoami gives (wave 7, CMP-3).
      const zone = async () =>
        (await h.run<{ organization: { time_zone: string | null } }>("whoami", "reviewer", {}))
          .organization.time_zone;
      expect(await zone()).toBe("UTC");
      await update("advise");
      const shown = await setCalendar(newYork);
      expect(shown).toMatchObject({
        checks_ceiling: "advise",
        calendar: { ...newYork, working_days: [1, 2, 3, 4, 5] },
      });
      expect(await zone()).toBe("America/New_York");
      expect(await setCalendar(newYork)).toEqual(shown);
      expect((await changes()).slice(before + 1)).toEqual([
        {
          setting: "calendar",
          from: {
            time_zone: "UTC",
            working_days: [0, 1, 2, 3, 4, 5, 6],
            holidays: "none",
            closed_days: [],
          },
          to: { ...newYork, working_days: [1, 2, 3, 4, 5], closed_days: [] },
        },
      ]);
      await update(null);
      expect(await h.run("get-organization-settings", "reviewer", {})).toMatchObject({
        checks_ceiling: null,
        calendar: { time_zone: "America/New_York" },
      });
    });

    it("keeps an organization's own closed days, sorted, and refuses one named twice", async () => {
      const closed = await setCalendar({
        ...newYork,
        holidays: "us_federal_dc",
        closed_days: ["2026-12-31", "2026-12-24"],
      });
      expect(closed).toMatchObject({
        calendar: { holidays: "us_federal_dc", closed_days: ["2026-12-24", "2026-12-31"] },
      });
      await expect(
        setCalendar({ ...newYork, closed_days: ["2026-12-24", "2026-12-24"] }),
      ).rejects.toHaveProperty("details.issues", [
        {
          path: ["calendar", "closed_days"],
          message: "Name each closed day once.",
          code: "invalid_value",
        },
      ]);
      await expect(setCalendar({ ...newYork, closed_days: ["2026-02-30"] })).rejects.toHaveProperty(
        "details.issues",
        [{ path: ["calendar", "closed_days", 0], message: "Enter a date.", code: "invalid_value" }],
      );
      // Each part given replaces its own and keeps the rest (review S4): a holiday change leaves
      // the closed days another change set.
      expect(await setCalendar({ holidays: "us_federal" })).toMatchObject({
        calendar: {
          time_zone: "America/New_York",
          holidays: "us_federal",
          closed_days: ["2026-12-24", "2026-12-31"],
        },
      });
      expect(await setCalendar({ working_days: [1, 2, 3, 4] })).toMatchObject({
        calendar: {
          holidays: "us_federal",
          working_days: [1, 2, 3, 4],
          closed_days: ["2026-12-24", "2026-12-31"],
        },
      });
      expect(await setCalendar({ ...newYork, closed_days: [] })).toMatchObject({
        calendar: { closed_days: [] },
      });
      // Never unset, as a 2026-10-11 caller's null once did.
      await expect(setCalendar(null)).rejects.toHaveProperty("details.issues", [
        {
          path: ["calendar"],
          message: "An organization always has a working calendar. Change its parts instead.",
        },
      ]);
    });

    it("says so, once, when the runtime no longer knows a stored zone, rather than count in UTC silently (N6)", async () => {
      expect(await setCalendar(newYork)).toMatchObject({
        calendar: { time_zone: "America/New_York" },
      });
      await asOwner(
        h,
        ["organization_settings"],
        sql`UPDATE organization_settings SET calendar_time_zone = 'Atlantis/Lost' WHERE organization_id = ${h.organization.organizationId}`,
      );
      const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      onTestFinished(async () => {
        warned.mockRestore();
        await setCalendar(newYork);
      });
      for (let i = 0; i < 2; i++)
        await h.sql("admin", (tx) =>
          calendarOf(tx, { organizationId: h.organization.organizationId }),
        );
      const said = warned.mock.calls
        .map(([line]) => String(line))
        .filter((l) => l.includes("calendar.zone_unknown"));
      expect(said).toHaveLength(1);
      expect(JSON.parse(said[0] as string)).toMatchObject({ zone: "Atlantis/Lost" });
    });

    it("needs org.manage, a known zone, and a working day", async () => {
      await fails(setCalendar(newYork, "reviewer"), "not_permitted");
      await expect(setCalendar({ ...newYork, time_zone: "Mars/Olympus" })).rejects.toHaveProperty(
        "details.issues",
        [
          {
            path: ["calendar", "time_zone"],
            message: "Choose a time zone such as Europe/London.",
            code: "invalid_value",
          },
        ],
      );
      // The one validator every time zone goes through caps its length (N5).
      await expect(
        setCalendar({ ...newYork, time_zone: `America/${"X".repeat(80)}` }),
      ).rejects.toHaveProperty("details.issues.0.path", ["calendar", "time_zone"]);
      await expect(setCalendar({ ...newYork, working_days: [] })).rejects.toHaveProperty(
        "details.issues",
        [
          {
            path: ["calendar", "working_days"],
            message: "Choose at least one working day.",
            code: "invalid_value",
          },
        ],
      );
    });

    it("leaves open deadlines as they were set until an owner recomputes them, audited", async () => {
      // Opened on a Wednesday at 12:30 UTC, a week or more on: whether the recount moves a due date
      // from one calendar day to another depends on the hour the case opens (opened at 04:30 UTC,
      // New York and Auckland count Legal review to the same day, and the entry names no due date),
      // so the clock is pinned and the test reads the same at any hour it runs. Nor may a US
      // federal holiday fall in the next three weeks: New York passes over it and Auckland, a
      // day ahead, does not, so the two counts land on the same day (opened 4 November 2026,
      // both reach 12 November past Veterans Day) and the entry names no due date. So the test
      // reads the same on any day it runs too.
      const opening = new Date(h.clock.now());
      opening.setUTCDate(opening.getUTCDate() + 7 + ((3 - opening.getUTCDay() + 7) % 7));
      opening.setUTCHours(12, 30, 0, 0);
      const holidayWithin = (from: Date) =>
        [from.getUTCFullYear(), from.getUTCFullYear() + 1]
          .flatMap(usFederalHolidays)
          .map((day) => Date.parse(`${day}T00:00:00Z`))
          .some((at) => at >= from.getTime() - DAY_MS && at <= from.getTime() + 21 * DAY_MS);
      while (holidayWithin(opening)) opening.setUTCDate(opening.getUTCDate() + 7);
      h.clock.set(opening);
      const c = await h.submittedPurchase();
      const legal = async () =>
        (
          await h.run<{ evaluation: { requirements: { id: string; dueAt?: string }[] } }>(
            "get-case",
            "admin",
            { project_id: h.organization.projectId, case_id: c.id },
          )
        ).evaluation.requirements.find((r) => r.id === "legal")?.dueAt;
      const stored = () =>
        h.sql("admin", (tx) =>
          rows<{ cr: Date; a: Date }>(
            tx,
            sql`SELECT cr.due_at AS cr, a.due_at AS a FROM case_requirements cr
                  JOIN assignments a ON a.case_requirement_id = cr.id AND a.status = 'open'
                 WHERE cr.case_id = ${c.id} AND cr.requirement_id = 'legal'`,
          ),
        );
      const was = await legal();
      const asOf = h.clock.now();
      const packageAt = async () =>
        (
          await assemblePackage({
            bundle: await h.sql("admin", (tx) =>
              buildBundle(tx, { caseId: c.id, projectId: h.organization.projectId, asOf }),
            ),
            formats: ["json"],
            generatedAt: asOf,
            generatedBy: { actor_id: h.people.admin.id, display_name: "Avery Admin" },
            pdfRenderer: h.ports.staticPdf,
          })
        ).packageJson;
      const packaged = await packageAt();
      h.clock.advance(60_000);
      await setCalendar({
        time_zone: "Pacific/Auckland",
        working_days: [1, 2, 3, 4, 5],
        holidays: "none",
      });
      await h.drain();
      // A calendar change reaches only cases started after it: this deadline stays as it was set.
      expect(await legal()).toBe(was);
      await fails(h.run("recompute-deadlines", "reviewer", {}), "not_permitted");
      // A dry run counts what a recompute would move, changing and recording nothing.
      const preview = await h.run<{ cases: number; moved: number }>(
        "recompute-deadlines",
        "admin",
        {
          dry_run: true,
        },
      );
      expect(preview.moved).toBeGreaterThanOrEqual(1);
      expect(await legal()).toBe(was);
      const done = await h.run<{ cases: number; moved: number }>(
        "recompute-deadlines",
        "admin",
        {},
      );
      expect(done).toEqual(preview);
      expect(done.cases).toBeGreaterThanOrEqual(1);
      expect(done.moved).toBeGreaterThanOrEqual(1);
      const now = await legal();
      expect(now).not.toBe(was);
      // Local midnight in Auckland, which is never midnight UTC.
      expect(new Date(now as string).getUTCHours()).not.toBe(0);
      // The Requirement's deadline moves; the Assignment keeps the deadline as asked then.
      expect((await stored()).map((r) => [r.cr.toISOString(), r.a.toISOString()])).toEqual([
        [now, was],
      ]);
      expect(
        await h.auditDetails("deadlines.recomputed", h.organization.organizationId),
      ).toContainEqual(done);
      // The case records the move in its history, worded by the engine, before and after.
      const history = await h.run<{ items: { command: string; sentence: string }[] }>(
        "get-case-history",
        "admin",
        { project_id: h.organization.projectId, case_id: c.id },
      );
      expect(history.items.at(-1)?.sentence).toMatch(
        /^The open deadlines were counted again on the organization's working calendar\. Deadlines now count in Pacific\/Auckland, Monday to Friday, with no holidays\. Before, they counted in America\/New_York, Monday to Friday, skipping US federal holidays\. Legal review is now due on .+, not .+\.$/,
      );
      // A read as of before the recompute counts in the calendar in force then, so it and the
      // Audit package keep what they said.
      const asOfRead = await h.run<{
        evaluation: { requirements: { id: string; dueAt?: string }[] };
      }>("get-case", "admin", {
        project_id: h.organization.projectId,
        case_id: c.id,
        as_of: asOf.toISOString(),
      });
      expect(asOfRead.evaluation.requirements.find((r) => r.id === "legal")?.dueAt).toBe(was);
      expect(await packageAt()).toBe(packaged);
      // Again, nothing is left to move.
      expect(await h.run("recompute-deadlines", "admin", {})).toEqual({ cases: 0, moved: 0 });
    });

    it("moves a deadline's instant across a holiday without naming a due date that stays the same day", async () => {
      // Opened on a Wednesday at 12:30 UTC, a weekday US federal holiday in the week after: New
      // York passes over it and counts Legal review's five working days to Thursday; Auckland,
      // already on Thursday and with no holidays, counts to the same Thursday. The deadline's
      // instant moves from New York's midnight to Auckland's, and the day a person reads does not.
      await setCalendar(newYork);
      const opening = new Date(h.clock.now());
      opening.setUTCDate(opening.getUTCDate() + 7 + ((3 - opening.getUTCDay() + 7) % 7));
      opening.setUTCHours(12, 30, 0, 0);
      const weekdayHolidayAfter = (from: Date) =>
        [from.getUTCFullYear(), from.getUTCFullYear() + 1]
          .flatMap(usFederalHolidays)
          .map((day) => new Date(`${day}T00:00:00Z`))
          .some((d) => {
            const after = d.getTime() - from.getTime();
            return after > 0 && after <= 7 * DAY_MS && d.getUTCDay() % 6 !== 0;
          });
      while (!weekdayHolidayAfter(opening)) opening.setUTCDate(opening.getUTCDate() + 7);
      h.clock.set(opening);
      const c = await h.submittedPurchase({ vendor: "Across a holiday" });
      const legal = async () =>
        (
          await h.run<{ evaluation: { requirements: { id: string; dueAt?: string }[] } }>(
            "get-case",
            "admin",
            { project_id: h.organization.projectId, case_id: c.id },
          )
        ).evaluation.requirements.find((r) => r.id === "legal")?.dueAt;
      const was = (await legal()) as string;
      h.clock.advance(60_000);
      await setCalendar({
        time_zone: "Pacific/Auckland",
        working_days: [1, 2, 3, 4, 5],
        holidays: "none",
      });
      const done = await h.run<{ cases: number; moved: number }>(
        "recompute-deadlines",
        "admin",
        {},
      );
      expect(done.moved).toBeGreaterThanOrEqual(1);
      const now = (await legal()) as string;
      // The instant moved, a day earlier in UTC, to the same Thursday where each calendar reads it.
      expect(now).not.toBe(was);
      const day = (at: string, timeZone: string) =>
        new Date(new Date(at).getTime() - 1).toLocaleDateString("en-CA", { timeZone });
      expect(day(now, "Pacific/Auckland")).toBe(day(was, "America/New_York"));
      const history = await h.run<{ items: { command: string; sentence: string }[] }>(
        "get-case-history",
        "admin",
        { project_id: h.organization.projectId, case_id: c.id },
      );
      const recount = history.items.at(-1)?.sentence ?? "";
      expect(recount).toMatch(/^The open deadlines were counted again/);
      expect(recount).not.toContain("Legal review is now due");
    });

    it("reads the Organization's names once for a recompute, not once per case (runtime R2-13)", async () => {
      await setCalendar(newYork);
      await h.submittedPurchase({ vendor: "Counted once, first" });
      await h.submittedPurchase({ vendor: "Counted once, second" });
      h.clock.advance(60_000);
      await setCalendar({
        time_zone: "Europe/Paris",
        working_days: [1, 2, 3, 4, 5],
        holidays: "none",
      });
      let preview = { cases: 0, moved: 0 };
      const texts = await statementTextsOf(h, async () => {
        preview = await h.run<{ cases: number; moved: number }>("recompute-deadlines", "admin", {
          dry_run: true,
        });
      });
      expect(preview.cases).toBeGreaterThanOrEqual(2);
      expect(texts.filter((t) => /\bFROM actors\s*$/.test(t.trim()))).toHaveLength(1);
    });
  });

  it("sets and unsets the default reminders, audited each time, and refuses a negative cap", async () => {
    const before = (await changes()).length;
    const set = { first_after_days: 2, every_days: 3, warn_before_days: 1, max: 4 };
    expect(await h.run("update-organization-settings", "admin", { reminders: set })).toMatchObject({
      reminders: set,
    });
    expect(await h.run("update-organization-settings", "admin", { reminders: null })).toMatchObject(
      {
        reminders: null,
      },
    );
    expect((await changes()).slice(before)).toEqual([
      { setting: "reminders", from: null, to: set },
      { setting: "reminders", from: set, to: null },
    ]);
    await expect(
      h.run("update-organization-settings", "admin", { reminders: { ...set, max: -1 } }),
    ).rejects.toHaveProperty("details.issues", [
      { path: ["reminders", "max"], message: "Enter 0 or more reminders.", code: "invalid_value" },
    ]);
  });
});
