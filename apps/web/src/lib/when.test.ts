import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdReaderTime } from "./format";
import { formatSnooze, snoozeOptions } from "./inbox";
import { addMonths, parseWhen } from "./when";

// A typed snooze or reminder time, read in the reader's own zone (review of p2-inbox, typed times).

// These read times on the device's own clock, the zone the process is put in: no page pins one.
beforeEach(() => {
  delete document.documentElement.dataset.timeZone;
});
afterEach(() => {
  document.documentElement.dataset.timeZone = "UTC";
});

/** Runs the block's tests with the process in `zone`, as a reader there. */
function inZone(zone: string) {
  let was: string | undefined;
  beforeEach(() => {
    was = process.env.TZ;
    process.env.TZ = zone;
  });
  afterEach(() => {
    if (was === undefined) delete process.env.TZ;
    else process.env.TZ = was;
  });
}

/** A local time in the zone in force: "2026-10-22 10:00". */
const local = (text: string) => {
  const [day = "", time = "00:00"] = text.split(" ");
  const [y, mo, d] = day.split("-").map(Number);
  const [h, m] = time.split(":").map(Number);
  return new Date(y as number, (mo as number) - 1, d, h, m, 0, 0);
};
const shown = (d: Date | undefined) =>
  d
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
    : undefined;

describe("parseWhen", () => {
  inZone("Europe/London");
  // A Thursday, 10:00.
  const now = () => local("2026-10-22 10:00");
  const when = (text: string, from = now()) => {
    const found = parseWhen(text, from);
    return found && { at: shown(found.until), label: found.label };
  };

  it("reads a span from now, with and without 'in'", () => {
    expect(when("in 2 minutes")).toEqual({ at: "2026-10-22 10:02", label: "In 2 minutes" });
    expect(when("2h")).toEqual({ at: "2026-10-22 12:00", label: "In 2 hours" });
    expect(when("30m")).toEqual({ at: "2026-10-22 10:30", label: "In 30 minutes" });
    expect(when("In 3 days")).toEqual({ at: "2026-10-25 10:00", label: "In 3 days" });
    expect(when("in 1 week")?.at).toBe("2026-10-29 10:00");
  });

  it("reads a day by its word, at 09:00 unless a time is said, and tonight at 18:00", () => {
    expect(when("tomorrow")).toEqual({ at: "2026-10-23 09:00", label: "Tomorrow" });
    expect(when("tomorrow 9am")).toEqual({ at: "2026-10-23 09:00", label: "Tomorrow at 09:00" });
    expect(when("tonight")).toEqual({ at: "2026-10-22 18:00", label: "Tonight" });
    // A weekday is the next one strictly after today: Thursday's "thursday" is a week on.
    expect(when("fri 14:00")).toEqual({ at: "2026-10-23 14:00", label: "Friday at 14:00" });
    expect(when("thursday")?.at).toBe("2026-10-29 09:00");
    expect(when("next week")).toEqual({ at: "2026-10-26 09:00", label: "Next week" });
  });

  it("holds next month to the month's last day", () => {
    expect(when("next month", local("2026-01-31 10:00"))?.at).toBe("2026-02-28 09:00");
    expect(when("next month", local("2028-01-31 10:00"))?.at).toBe("2028-02-29 09:00");
    expect(shown(addMonths(local("2026-03-31 09:00"), 1))).toBe("2026-04-30 09:00");
  });

  it("reads a time alone as today's, or tomorrow's once it has passed", () => {
    expect(when("5pm")).toEqual({ at: "2026-10-22 17:00", label: "Today at 17:00" });
    expect(when("5pm", local("2026-10-22 18:00"))).toEqual({
      at: "2026-10-23 17:00",
      label: "Tomorrow at 17:00",
    });
    expect(when("9:30")?.at).toBe("2026-10-23 09:30");
  });

  it("reads a date either way round, rolling one already past to next year", () => {
    expect(when("23 Oct")).toEqual({ at: "2026-10-23 09:00", label: "23 Oct" });
    expect(when("Oct 23 9:30")).toEqual({ at: "2026-10-23 09:30", label: "23 Oct at 09:30" });
    expect(when("23 Oct", local("2026-10-24 10:00"))?.at).toBe("2027-10-23 09:00");
  });

  it("reads an hour after 'at' as a working hour, and noon (daily walkthrough, D-4)", () => {
    expect(when("at 9")).toEqual({ at: "2026-10-23 09:00", label: "Tomorrow at 09:00" });
    expect(when("at 3")).toEqual({ at: "2026-10-22 15:00", label: "Today at 15:00" });
    expect(when("tomorrow at 9")).toEqual({ at: "2026-10-23 09:00", label: "Tomorrow at 09:00" });
    expect(when("friday at 2")?.at).toBe("2026-10-23 14:00");
    expect(when("noon")).toEqual({ at: "2026-10-22 12:00", label: "Today at 12:00" });
    expect(when("tomorrow at noon")?.at).toBe("2026-10-23 12:00");
  });

  it("reads the parts of a day, the end of a day or a week, and next with a weekday", () => {
    expect(when("this afternoon")).toEqual({ at: "2026-10-22 14:00", label: "This afternoon" });
    expect(when("this evening")).toEqual({ at: "2026-10-22 18:00", label: "This evening" });
    expect(when("eod")).toEqual({ at: "2026-10-22 17:00", label: "End of day" });
    expect(when("end of day", local("2026-10-22 18:00"))).toEqual({
      at: "2026-10-23 17:00",
      label: "End of tomorrow",
    });
    expect(when("end of week")).toEqual({ at: "2026-10-23 17:00", label: "End of this week" });
    expect(when("end of next week")?.at).toBe("2026-10-30 17:00");
    // Once the week's working days are over, the coming Friday is next week's end (review N8).
    const lateFriday = { at: "2026-10-30 17:00", label: "End of next week" };
    expect(when("end of week", local("2026-10-23 18:00"))).toEqual(lateFriday);
    expect(when("end of next week", local("2026-10-23 18:00"))).toEqual(lateFriday);
    expect(when("end of week", local("2026-10-24 10:00"))).toEqual(lateFriday);
    expect(when("end of next week", local("2026-10-25 10:00"))).toEqual(lateFriday);
    // Next Friday is next week's, Monday to Sunday: from Thursday the 22nd, the 30th.
    expect(when("next friday")).toEqual({ at: "2026-10-30 09:00", label: "Next Friday" });
    expect(when("next monday at 10")?.at).toBe("2026-10-26 10:00");
  });

  it("answers nothing for what it does not know, a time not after now, or one past a year", () => {
    for (const text of [
      "",
      "soon",
      "in 400 days",
      "31 Feb",
      "9",
      "25:00",
      "today",
      "in 0 minutes",
      "midnight",
      "at 0",
      "this morning",
      "next blursday",
    ])
      expect(when(text), text).toBeUndefined();
  });

  it("offers a month from now held to the month's last day, as the presets do (review N7)", () => {
    const month = snoozeOptions(local("2026-01-31 10:00")).find((o) => o.id === "month");
    expect(shown(month?.until)).toBe("2026-02-28 09:00");
  });
});

describe("parseWhen across a change of the clocks", () => {
  describe("in New York", () => {
    inZone("America/New_York");
    it("keeps the hour across spring forward and fall back", () => {
      // The zone is in force: summer is four hours behind UTC, winter five.
      expect(new Date(2026, 6, 1).getTimezoneOffset()).toBe(240);
      expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(300);
      // 8 March 2026 at 02:00 the clocks go forward; 1 November at 02:00 back.
      expect(shown(parseWhen("tomorrow", local("2026-03-07 10:00"))?.until)).toBe(
        "2026-03-08 09:00",
      );
      expect(shown(parseWhen("in 1 day", local("2026-03-07 10:00"))?.until)).toBe(
        "2026-03-08 10:00",
      );
      expect(shown(parseWhen("in 1 day", local("2026-10-31 10:00"))?.until)).toBe(
        "2026-11-01 10:00",
      );
      // Two hours are two hours, whatever the clock says.
      const from = local("2026-03-08 01:00");
      expect(parseWhen("2h", from)?.until.getTime()).toBe(from.getTime() + 2 * 3_600_000);
      expect(shown(parseWhen("2h", from)?.until)).toBe("2026-03-08 04:00");
    });
  });

  describe("in London", () => {
    inZone("Europe/London");
    it("keeps the hour across spring forward and fall back", () => {
      expect(new Date(2026, 6, 1).getTimezoneOffset()).toBe(-60);
      // 29 March 2026 at 01:00 the clocks go forward; 25 October at 02:00 back.
      expect(shown(parseWhen("tomorrow 8:00", local("2026-03-28 22:00"))?.until)).toBe(
        "2026-03-29 08:00",
      );
      expect(shown(parseWhen("sunday", local("2026-10-23 10:00"))?.until)).toBe("2026-10-25 09:00");
      expect(shown(parseWhen("in 1 week", local("2026-10-20 10:00"))?.until)).toBe(
        "2026-10-27 10:00",
      );
    });
  });
});

describe("the reader's zone, not the device's (review S6)", () => {
  inZone("Europe/London");
  // Thursday 10:00 in London is 18:00 in Tokyo.
  const now = () => local("2026-10-22 10:00");

  it("reads a typed time on the wall clock of the zone times are shown in", () => {
    const found = parseWhen("tomorrow 9am", now(), "Asia/Tokyo");
    expect(found?.until.toISOString()).toBe("2026-10-23T00:00:00.000Z");
    expect(parseWhen("in 2 hours", now(), "Asia/Tokyo")?.until.getTime()).toBe(
      now().getTime() + 2 * 3_600_000,
    );
  });

  it("offers presets, and says when one ends, in that zone", () => {
    const tomorrow = snoozeOptions(now(), "Asia/Tokyo").find((o) => o.id === "tomorrow");
    expect(tomorrow?.until.toISOString()).toBe("2026-10-23T00:00:00.000Z");
    // Past Tokyo's 18:00 evening by then, so This evening is not offered.
    expect(snoozeOptions(now(), "Asia/Tokyo").some((o) => o.id === "evening")).toBe(false);
    expect(formatSnooze(new Date("2026-10-23T00:00:00.000Z"), now(), "Asia/Tokyo")).toBe(
      "Fri 23 Oct, 09:00",
    );
  });
});

describe("a 12-hour reader's bare time (review S11)", () => {
  inZone("Europe/London");
  beforeEach(() => holdReaderTime(null, "12h"));
  afterEach(() => holdReaderTime(null, "24h"));
  const read = (text: string, from: string) => {
    const found = parseWhen(text, local(from));
    return found && { at: shown(found.until), label: found.label };
  };

  it("reads 2:30 alone as the next 2:30, morning or afternoon", () => {
    expect(read("2:30", "2026-10-22 10:00")).toEqual({
      at: "2026-10-22 14:30",
      label: "Today at 2:30 pm",
    });
    expect(read("2:30", "2026-10-22 01:00")).toEqual({
      at: "2026-10-22 02:30",
      label: "Today at 2:30 am",
    });
    expect(read("9:15", "2026-10-22 22:00")).toEqual({
      at: "2026-10-23 09:15",
      label: "Tomorrow at 9:15 am",
    });
  });

  it("reads it with a day as a working hour, and 14:30 as itself", () => {
    expect(read("fri 2:30", "2026-10-22 10:00")?.at).toBe("2026-10-23 14:30");
    expect(read("fri 9:30", "2026-10-22 10:00")?.at).toBe("2026-10-23 09:30");
    expect(read("14:30", "2026-10-22 10:00")?.at).toBe("2026-10-22 14:30");
  });
});
