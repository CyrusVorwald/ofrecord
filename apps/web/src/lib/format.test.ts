import { describe, expect, it } from "vitest";
import {
  byDay,
  clockWords,
  counted,
  countedNames,
  formatAge,
  formatAgo,
  formatDate,
  formatDateTime,
  formatHours,
  formatInstant,
  formatMonth,
  formatShare,
  formatShortDate,
  formatTime,
  groupAmount,
  grouped,
  holdReaderTime,
  inputOfInstant,
  instantOfInput,
  instantOfWall,
  lastDayOf,
  nextDay,
  noun,
  readerZone,
  startingCurrency,
  utcDay,
  wallOf,
} from "./format";

describe("what the client words itself", () => {
  it("writes a share as a whole percent, hours with their unit, and none where nothing was measured", () => {
    expect(formatShare(0.8)).toBe("80%");
    expect(formatShare(2 / 3)).toBe("67%");
    expect(formatShare(0.005)).toBe("1%");
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(1)).toBe("100%");
    expect(formatShare(1 / 300)).toBe("under 1%");
    expect(formatShare(199 / 200)).toBe("over 99%");
    expect(formatShare(null)).toBe("None");
    expect(formatHours(312.5)).toBe("312.5 h");
    expect(formatHours(12.04, 40)).toBe("12 h and 40 h");
    expect(formatHours(3, 5, 0)).toBe("3 h, 5 h, and 0 h");
    expect(formatHours(null, null)).toBe("None");
  });

  it("writes an instant in the reader's zone, named, and a day alone as itself", () => {
    const ny = "America/New_York";
    expect(formatDate("2026-09-27T23:30:00.000Z", "UTC")).toBe("27 September 2026");
    expect(formatDateTime("2026-05-03T14:05:59.000Z", "UTC")).toBe("3 May 2026, 14:05 UTC");
    expect(formatDateTime("2026-05-03T04:07:00.000+02:00", "UTC")).toBe("3 May 2026, 02:07 UTC");
    expect(formatInstant("2026-05-03T14:05:07.900Z", "UTC")).toBe("3 May 2026, 14:05:07 UTC");
    expect(formatDateTime("2026-10-06T02:22:00.000Z", ny)).toBe("5 October 2026, 22:22 EDT");
    expect(formatDateTime("2026-12-06T02:22:00.000Z", ny)).toBe("5 December 2026, 21:22 EST");
    expect(formatInstant("2026-10-06T02:22:09.000Z", ny)).toBe("5 October 2026, 22:22:09 EDT");
    // A policy's day is UTC's, whatever the reader's zone, and prints as itself.
    expect(utcDay(new Date("2026-05-03T23:30:00.000-02:00"))).toBe("2026-05-04");
    expect(formatDate("2026-05-04", ny)).toBe("4 May 2026");
    expect(formatShortDate("2026-05-04", ny)).toBe("4 May");
    expect(formatShortDate("2026-05-03T23:30:00.000-02:00", "UTC")).toBe("4 May");
    expect(formatShortDate("2026-10-12T09:00:00.000Z", "UTC")).toBe("12 Oct");
  });

  it("names the reader's own day across midnight, as the audit's capture at 22:57 in New York should have", () => {
    const at = "2026-10-21T02:57:00.000Z";
    expect(formatDate(at, "America/New_York")).toBe("20 October 2026");
    expect(formatDate(at, "Europe/London")).toBe("21 October 2026");
    expect(formatShortDate(at, "America/Los_Angeles")).toBe("20 Oct");
    expect(formatTime(at, "America/New_York")).toBe("22:57");
    expect(formatDate(at, "Asia/Tokyo")).toBe("21 October 2026");
  });

  it("takes a page's pinned zone over the browser's", () => {
    const was = document.documentElement.dataset.timeZone;
    document.documentElement.dataset.timeZone = "America/New_York";
    try {
      expect(readerZone()).toBe("America/New_York");
      expect(formatDate("2026-10-21T02:57:00.000Z")).toBe("20 October 2026");
    } finally {
      document.documentElement.dataset.timeZone = was;
    }
  });

  it("writes how long ago an instant was in the list's short form", () => {
    const now = new Date("2026-09-28T12:00:00.000Z");
    const ago = (ms: number) => formatAge(new Date(now.getTime() - ms).toISOString(), now);
    const minute = 60_000;
    const day = 1_440 * minute;
    expect([ago(0), ago(5 * minute), ago(125 * minute), ago(3 * day), ago(65 * day)]).toEqual([
      "now",
      "5m",
      "2h",
      "3d",
      "2mo",
    ]);
    expect(ago(800 * day)).toBe("2y");
    // Either side of each unit's edge.
    expect(
      [59 * minute, 60 * minute, day - minute, day, 29 * day, 30 * day, 364 * day, 365 * day].map(
        ago,
      ),
    ).toEqual(["59m", "1h", "23h", "1d", "29d", "1mo", "12mo", "1y"]);
  });
});

describe("a month and year (CMP-3)", () => {
  it("is the instant's month in the reader's zone, never UTC's", () => {
    // 21:00 in New York on 31 October is 1 November in UTC.
    const late = "2026-11-01T01:00:00.000Z";
    expect(formatMonth(late, "America/New_York")).toBe("Oct 2026");
    expect(formatMonth(late, "UTC")).toBe("Nov 2026");
    expect(formatMonth("2026-10-15T12:00:00.000Z")).toBe("Oct 2026");
  });
});

describe("a list grouped by day", () => {
  const now = new Date("2026-10-20T15:00:00Z");
  it("names today, yesterday, and earlier days by their date, keeping the order", () => {
    const at = [
      "2026-10-20T14:02:00Z",
      "2026-10-20T09:00:00Z",
      "2026-10-19T23:59:00Z",
      "2026-10-14T08:00:00Z",
    ];
    expect(byDay(at, (a) => a, now, "UTC")).toEqual([
      { heading: "Today", items: [at[0], at[1]] },
      { heading: "Yesterday", items: [at[2]] },
      { heading: formatDate(at[3] as string, "UTC"), items: [at[3]] },
    ]);
    expect(formatTime(at[0] as string, "UTC")).toBe("14:02");
  });

  it("names yesterday by the calendar, across a clock change", () => {
    // 00:30 on 9 March 2026 in New York, a day after the clocks went forward: 8 March is yesterday.
    const after = new Date("2026-03-09T04:30:00Z");
    expect(byDay(["2026-03-08T17:00:00Z"], (a) => a, after, "America/New_York")[0]?.heading).toBe(
      "Yesterday",
    );
  });

  it("groups by the reader's day, so a late evening stays in its own day", () => {
    const at = ["2026-10-20T14:02:00Z", "2026-10-20T03:00:00Z"];
    // 03:00Z on 20 October is 23:00 on 19 October in New York.
    expect(byDay(at, (a) => a, now, "America/New_York").map((g) => g.heading)).toEqual([
      "Today",
      "Yesterday",
    ]);
  });
});

describe("how long ago, inside a line", () => {
  const now = new Date("2026-10-20T12:00:00.000Z");
  const ago = (ms: number) => formatAgo(new Date(now.getTime() - ms).toISOString(), now);
  it("says the list's short age with ago, as Linear's activity does, then the date from a week back (final review I9)", () => {
    expect(ago(10_000)).toBe("just now");
    expect(ago(60_000)).toBe("1m ago");
    expect(ago(2 * 3_600_000)).toBe("2h ago");
    expect(ago(3 * 86_400_000)).toBe("3d ago");
    expect(ago(8 * 86_400_000)).toBe("12 October 2026");
  });
});

describe("a counted noun (final review I12)", () => {
  it("groups the number and picks the noun by it, as a reader reads it", () => {
    expect(counted(1, "case")).toBe("1 case");
    expect(counted(1204, "case")).toBe("1,204 cases");
    expect(counted(2, "reply", "replies")).toBe("2 replies");
    expect(countedNames(3, { one: "Vendor", many: "Vendors" })).toBe("3 vendors");
    expect(countedNames(3, { one: "NASA grant", many: "NASA grants" })).toBe("3 NASA grants");
  });

  it("picks the noun or verb alone where the number stands elsewhere, and groups a count alone", () => {
    expect(noun(1, "case")).toBe("case");
    expect(noun(0, "case")).toBe("cases");
    expect(noun(2, "is", "are")).toBe("are");
    expect(grouped(1204)).toBe("1,204");
  });
});

describe("groupAmount", () => {
  it("groups an amount's whole part as a person reads it, and leaves anything else as it is", () => {
    expect(groupAmount("1050.00")).toBe("1,050.00");
    expect(groupAmount("-1234567")).toBe("-1,234,567");
    expect(groupAmount("12.5")).toBe("12.5");
    expect(groupAmount("1,050.00")).toBe("1,050.00");
  });
});

describe("the currency a new amount starts in (review S4)", () => {
  it("guesses it from the working calendar's zone, US dollars where that says nothing plainer", () => {
    expect(startingCurrency("America/New_York")).toBe("USD");
    expect(startingCurrency("Europe/London")).toBe("GBP");
    expect(startingCurrency("Europe/Paris")).toBe("EUR");
    expect(startingCurrency("America/Toronto")).toBe("CAD");
    expect(startingCurrency(null)).toBe("USD");
  });
});

describe("how the reader reads times (daily walkthrough D-14)", () => {
  it("says a time on the reader's clock, 24-hour unless they chose 12", () => {
    holdReaderTime(null, "24h");
    expect([clockWords(9, 0), clockWords(14, 5)]).toEqual(["09:00", "14:05"]);
    expect(formatTime("2026-05-03T14:05:00Z", "UTC")).toBe("14:05");
    holdReaderTime(null, "12h");
    expect([clockWords(9, 0), clockWords(14, 5), clockWords(0, 30), clockWords(12, 0)]).toEqual([
      "9:00 am",
      "2:05 pm",
      "12:30 am",
      "12:00 pm",
    ]);
    expect(formatTime("2026-05-03T14:05:00Z", "UTC")).toBe("2:05 pm");
    holdReaderTime(null, "24h");
  });

  it("names the reader's zone: a pinned one, else the one they chose, else the browser's", () => {
    const pinned = document.documentElement.dataset.timeZone;
    delete document.documentElement.dataset.timeZone;
    holdReaderTime("Asia/Tokyo", "24h");
    expect(readerZone()).toBe("Asia/Tokyo");
    document.documentElement.dataset.timeZone = "Europe/London";
    expect(readerZone()).toBe("Europe/London");
    holdReaderTime(null, "24h");
    if (pinned) document.documentElement.dataset.timeZone = pinned;
    else delete document.documentElement.dataset.timeZone;
  });
});

describe("a date and time field, in the zone times are shown in (review R2-S5)", () => {
  it("shows and reads its wall time in the pinned zone, not the device's", () => {
    const was = process.env.TZ;
    process.env.TZ = "Europe/London";
    document.documentElement.dataset.timeZone = "America/New_York";
    try {
      // 14:30 in London is 09:30 in New York on 16 October.
      expect(inputOfInstant("2026-10-16T13:30:00.000Z")).toBe("2026-10-16T09:30");
      expect(instantOfInput("2026-10-16T09:30")?.toISOString()).toBe("2026-10-16T13:30:00.000Z");
      expect(instantOfInput("not a time")).toBeUndefined();
    } finally {
      document.documentElement.dataset.timeZone = "UTC";
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
});

describe("the device's own clock change, with another zone pinned (review R3-S1)", () => {
  it("never shifts a pinned zone's wall time by the device's skipped hour", () => {
    const was = process.env.TZ;
    // London skips 01:00 to 02:00 on 28 March 2027; New York has already changed.
    process.env.TZ = "Europe/London";
    document.documentElement.dataset.timeZone = "America/New_York";
    try {
      expect(inputOfInstant("2027-03-28T05:30:00.000Z")).toBe("2027-03-28T01:30");
      expect(instantOfInput("2027-03-28T01:30")?.toISOString()).toBe("2027-03-28T05:30:00.000Z");
      const wall = wallOf(new Date("2027-03-28T05:30:00.000Z"), "America/New_York");
      expect(wall.toISOString()).toBe("2027-03-28T01:30:00.000Z");
      expect(instantOfWall(wall, "America/New_York").toISOString()).toBe(
        "2027-03-28T05:30:00.000Z",
      );
    } finally {
      document.documentElement.dataset.timeZone = "UTC";
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
});

describe("days as delegations name them (final review I7)", () => {
  it("steps to the next day, and names the last day something ending at a midnight holds", () => {
    expect(nextDay("2026-10-31")).toBe("2026-11-01");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(lastDayOf("2026-10-25T04:00:00.000Z")).toBe("2026-10-25T03:59:59.999Z");
    expect(formatDate(lastDayOf("2026-10-25T04:00:00.000Z"), "America/New_York")).toBe(
      "24 October 2026",
    );
  });
});
