import { describe, expect, it } from "vitest";
import {
  calendarSentence,
  remindedText,
  remindersSentence,
  suggestedCalendar,
  workingDaysWords,
} from "./calendar";

describe("the working calendar's words", () => {
  it("says a run of days as a range, all seven as every day, and others as a list", () => {
    expect(workingDaysWords([1, 2, 3, 4, 5])).toBe("Monday to Friday");
    expect(workingDaysWords([5, 4, 3, 2, 1])).toBe("Monday to Friday");
    expect(workingDaysWords([0, 1, 2, 3, 4, 5, 6])).toBe("every day");
    expect(workingDaysWords([1, 3, 5])).toBe("Monday, Wednesday, and Friday");
    expect(workingDaysWords([6, 0])).toBe("Saturday and Sunday");
    expect(workingDaysWords([2])).toBe("Tuesday");
  });

  it("says the calendar in one sentence", () => {
    expect(calendarSentence(suggestedCalendar("America/New_York"))).toBe(
      "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays.",
    );
    expect(
      calendarSentence({
        time_zone: "Europe/London",
        working_days: [1, 2, 3, 4],
        holidays: "none",
      }),
    ).toBe("Deadlines count in Europe/London, Monday to Thursday, with no holidays.");
  });
});

describe("an assignment's reminders", () => {
  it("say how many of the most it may be sent, from the first", () => {
    expect(remindedText([])).toBeNull();
    expect(remindedText([{ reminders_sent: 0, reminders_max: 5 }])).toBeNull();
    expect(remindedText([{ reminders_sent: 2, reminders_max: 5 }])).toBe("Reminded 2 of 5 times.");
    expect(remindedText([{ reminders_sent: 1, reminders_max: 1 }])).toBe("Reminded 1 of 1 time.");
  });
});

describe("the default reminders' sentence", () => {
  it("says the three numbers and the cap, or none", () => {
    expect(
      remindersSentence({ first_after_days: 1, every_days: 2, warn_before_days: 1, max: 5 }),
    ).toBe(
      "Reminders come first after 1 business day, then every 2 business days, with a warning 1 business day before the deadline, at most 5 to each assignment.",
    );
    expect(
      remindersSentence({ first_after_days: 3, every_days: 1, warn_before_days: 0, max: 2 }),
    ).toBe(
      "Reminders come first after 3 business days, then every 1 business day, at most 2 to each assignment.",
    );
    expect(
      remindersSentence({ first_after_days: 1, every_days: 1, warn_before_days: 0, max: 0 }),
    ).toBe("No reminders are sent.");
  });
});
