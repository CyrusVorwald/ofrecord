import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, formatInstant } from "./text.ts";

describe("dates and instants", () => {
  const at = new Date("2026-05-03T14:05:07.900Z");

  it("prints an instant to the second in UTC, without locale dependence", () => {
    expect(formatInstant(at)).toBe("3 May 2026, 14:05:07 UTC");
    expect(formatInstant(new Date("2026-12-31T23:59:59Z"))).toBe("31 December 2026, 23:59:59 UTC");
    expect(formatInstant(new Date("2026-01-01T00:00:00Z"))).toBe("1 January 2026, 00:00:00 UTC");
  });

  it("keeps notices to the minute and dates to the day", () => {
    expect(formatDateTime(at)).toBe("3 May 2026, 14:05 UTC");
    expect(formatDate(at)).toBe("3 May 2026");
  });
});
