import { describe, expect, it } from "vitest";
import { calendarSentence, suggestedCalendar, workingDaysWords } from "./calendar";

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
