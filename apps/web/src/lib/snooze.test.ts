import { describe, expect, it } from "vitest";
import {
  dayOf,
  firstPickable,
  formatSnoozeTime,
  pickedTime,
  snoozedSentence,
  snoozePresets,
} from "./snooze";

// The tests read and build times in the reader's own zone, as the menu does.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe("the snooze menu's times", () => {
  it("offers an hour and three hours on, tomorrow at 9:00, and the coming Monday at 9:00", () => {
    // Saturday 10 October 2026, 12:40:30.
    const now = new Date(local(2026, 10, 10, 12, 40).getTime() + 30_000);
    expect(snoozePresets(now).map((p) => [p.label, p.at])).toEqual([
      ["In an hour", local(2026, 10, 10, 13, 40)],
      ["Later today", local(2026, 10, 10, 15, 40)],
      ["Tomorrow", local(2026, 10, 11, 9)],
      ["Next week", local(2026, 10, 12, 9)],
    ]);
  });

  it("takes next week on a Monday as the Monday after, and on a Sunday as tomorrow", () => {
    const week = (now: Date) => snoozePresets(now).find((p) => p.id === "week")?.at;
    expect(week(local(2026, 10, 12, 8))).toEqual(local(2026, 10, 19, 9));
    expect(week(local(2026, 10, 11, 20))).toEqual(local(2026, 10, 12, 9));
    // Across a month's end.
    expect(week(local(2026, 10, 30, 9))).toEqual(local(2026, 11, 2, 9));
  });

  it("reads a picked day at the time typed, 9:00 with none, and nothing the calendar lacks", () => {
    expect(pickedTime("2026-10-14")).toEqual(local(2026, 10, 14, 9));
    expect(pickedTime("2026-10-14", "15:30")).toEqual(local(2026, 10, 14, 15, 30));
    expect(pickedTime("2026-10-14", "24:00")).toBeUndefined();
    expect(pickedTime("2026-02-30", "09:00")).toBeUndefined();
    expect(pickedTime("")).toBeUndefined();
    expect(firstPickable(local(2026, 10, 31, 23))).toBe("2026-11-01");
    expect(dayOf(local(2026, 1, 5, 23))).toBe("2026-01-05");
  });

  it("says when a snooze ends by the reader's own day", () => {
    const now = local(2026, 10, 10, 12);
    expect(formatSnoozeTime(local(2026, 10, 10, 15, 5), now)).toBe("today, 15:05");
    expect(formatSnoozeTime(local(2026, 10, 11, 9), now)).toBe("tomorrow, 09:00");
    expect(formatSnoozeTime(local(2026, 10, 12, 9), now)).toBe("Mon 12 Oct, 09:00");
  });

  it("tells the reader what was done, and when the deadline came first", () => {
    const now = local(2026, 10, 10, 12);
    const until = local(2026, 10, 11, 9).toISOString();
    const row = { case_number: 12 };
    expect(snoozedSentence(row, { snoozed_until: until, at_deadline: false }, now)).toBe(
      "Snoozed Case 12 until tomorrow, 09:00.",
    );
    expect(snoozedSentence(row, { snoozed_until: until, at_deadline: true }, now)).toBe(
      "Snoozed Case 12 until its deadline, tomorrow, 09:00.",
    );
    expect(snoozedSentence(row, { snoozed_until: null, at_deadline: false }, now)).toBe(
      "Case 12 is back in your work.",
    );
  });
});
