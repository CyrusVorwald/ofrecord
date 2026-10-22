import { describe, expect, it } from "vitest";
import type { WorkingCalendar } from "./calendar.ts";
import { definitionChanges } from "./definition-changes.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";
import { DEFAULT_REMINDERS, reminderTimes } from "./reminders.ts";
import { verify } from "./verify.ts";

// Reminders as three numbers and a cap (docs/process-definition.md, Reminders), in the
// Organization's working calendar: Legal review opens on Friday 9 October 2026 at 10:00 in New
// York, Monday the 12th is Columbus Day, and it is due at the end of Monday the 19th.

const newYork: WorkingCalendar = {
  timeZone: "America/New_York",
  workingDays: [1, 2, 3, 4, 5],
  holidays: "us_federal",
};
const openedAt = new Date("2026-10-09T14:00:00Z");
const dueAt = new Date("2026-10-20T04:00:00Z");
const shown = (list: { at: Date; warning: boolean }[]) =>
  list.map((r) => `${r.at.toISOString().slice(0, 16)}${r.warning ? " warning" : ""}`);

describe("reminders", () => {
  it("come at 09:00 local on working days, every two, then the warning a day before, never after", () => {
    expect(shown(reminderTimes({ openedAt, dueAt }, DEFAULT_REMINDERS, newYork))).toEqual([
      "2026-10-13T13:00",
      "2026-10-15T13:00",
      // The warning replaces Monday's reminder: from the day before the deadline, it speaks.
      "2026-10-16T13:00 warning",
    ]);
  });

  it("run to the cap without a deadline, and keep the warning under it", () => {
    expect(shown(reminderTimes({ openedAt }, DEFAULT_REMINDERS, newYork))).toEqual([
      "2026-10-13T13:00",
      "2026-10-15T13:00",
      "2026-10-19T13:00",
      "2026-10-21T13:00",
      "2026-10-23T13:00",
    ]);
    expect(
      shown(reminderTimes({ openedAt, dueAt }, { ...DEFAULT_REMINDERS, max: 2 }, newYork)),
    ).toEqual(["2026-10-13T13:00", "2026-10-16T13:00 warning"]);
    expect(reminderTimes({ openedAt, dueAt }, { ...DEFAULT_REMINDERS, max: 0 }, newYork)).toEqual(
      [],
    );
  });

  it("give no warning before the assignment opened or with none asked, and none past the deadline", () => {
    const soon = new Date("2026-10-10T04:00:00Z");
    expect(reminderTimes({ openedAt, dueAt: soon }, DEFAULT_REMINDERS, newYork)).toEqual([]);
    expect(
      shown(
        reminderTimes({ openedAt, dueAt }, { ...DEFAULT_REMINDERS, warnBeforeDays: 0 }, newYork),
      ),
    ).toEqual(["2026-10-13T13:00", "2026-10-15T13:00", "2026-10-19T13:00"]);
  });

  it("are verified against the deadlines they are for, and said in a version's changes", () => {
    const late = { ...purchaseRequest, reminders: { ...DEFAULT_REMINDERS, firstAfterDays: 5 } };
    expect(
      verify(late, references)
        .findings.filter((f) => f.code === "reminder-after-deadline")
        .map((f) => f.message),
    ).toEqual(["The first reminder comes after Legal review is already due."]);
    expect(definitionChanges(purchaseRequest, late, references)).toEqual([
      "Reminders now come first after 5 business days, then every 2 business days, with a warning 1 business day before the deadline, at most 5 to each assignment.",
    ]);
    expect(definitionChanges(late, withRequirement("legal", {}), references)).toEqual([
      "Reminders now follow the organization's default.",
    ]);
    // With a cap of none they never come, and with no warning the sentence leaves it out.
    const withReminders = (patch: Partial<typeof DEFAULT_REMINDERS>) => ({
      ...purchaseRequest,
      reminders: { ...DEFAULT_REMINDERS, ...patch },
    });
    expect(definitionChanges(purchaseRequest, withReminders({ max: 0 }), references)).toEqual([
      "Reminders now come never.",
    ]);
    expect(
      definitionChanges(purchaseRequest, withReminders({ warnBeforeDays: 0 }), references),
    ).toEqual([
      "Reminders now come first after 1 business day, then every 2 business days, at most 5 to each assignment.",
    ]);
  });
});
