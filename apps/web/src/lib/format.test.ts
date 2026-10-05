import { describe, expect, it } from "vitest";
import {
  formatAge,
  formatDate,
  formatDateTime,
  formatInstant,
  formatShortDate,
  utcDay,
} from "./format";

describe("what the client words itself", () => {
  it("writes a day and an instant in UTC, as the engine does", () => {
    expect(formatDate("2026-09-27T23:30:00.000Z")).toBe("27 September 2026");
    expect(formatDateTime("2026-05-03T14:05:59.000Z")).toBe("3 May 2026, 14:05 UTC");
    expect(formatDateTime("2026-05-03T04:07:00.000+02:00")).toBe("3 May 2026, 02:07 UTC");
    expect(formatInstant("2026-05-03T14:05:07.900Z")).toBe("3 May 2026, 14:05:07 UTC");
    // A policy's day is UTC's, whatever the reader's zone, and prints as itself.
    expect(utcDay(new Date("2026-05-03T23:30:00.000-02:00"))).toBe("2026-05-04");
    expect(formatDate("2026-05-04")).toBe("4 May 2026");
  });

  it("writes a list's day without the year of the day it is read on", () => {
    const now = new Date("2026-09-27T12:00:00.000Z");
    expect(formatShortDate("2026-05-03T23:30:00.000Z", now)).toBe("3 May");
    expect(formatShortDate("2025-12-31T23:30:00.000Z", now)).toBe("31 Dec 2025");
    expect(formatShortDate("2026-09-27T12:00:00.000Z", now)).toBe("27 Sep");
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
