import { describe, expect, it } from "vitest";
import {
  describeTests,
  formatDate,
  formatDateTime,
  formatInstant,
  groupDigits,
  renderLiteral,
} from "./text.ts";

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
    expect(formatDateTime(new Date("2026-01-09T00:00:59.999Z"))).toBe("9 January 2026, 00:00 UTC");
    expect(formatDateTime(new Date("2026-12-31T23:59:59Z"))).toBe("31 December 2026, 23:59 UTC");
    expect(formatDateTime(new Date("2026-05-03T23:30:00-05:00"))).toBe("4 May 2026, 04:30 UTC");
  });
});

describe("numbers", () => {
  it.each([
    ["0", "0"],
    ["999", "999"],
    ["1000", "1,000"],
    ["1234567.5", "1,234,567.5"],
    ["-30000.00", "-30,000.00"],
    ["-999", "-999"],
    ["1234.567891234", "1,234.567891234"],
    ["0.00012345", "0.00012345"],
    ["123456789012345678901234567890", "123,456,789,012,345,678,901,234,567,890"],
    ["1e+21", "1e+21"],
    ["", ""],
  ])("groups %s as %s", (numeral, grouped) => {
    expect(groupDigits(numeral)).toBe(grouped);
  });

  it("groups a numeral of a million digits in one pass", () => {
    const numeral = "9".repeat(1_000_000);
    const started = performance.now();
    const grouped = groupDigits(numeral);
    expect(performance.now() - started).toBeLessThan(250);
    expect(grouped.split(",")).toHaveLength(333_334);
    expect(grouped.replaceAll(",", "")).toBe(numeral);
  });

  it("renders a number literal grouped, with every decimal it holds", () => {
    expect(renderLiteral(25000)).toBe("25,000");
    expect(renderLiteral(1234.5678)).toBe("1,234.5678");
    expect(renderLiteral(-12500)).toBe("-12,500");
  });

  it("renders an empty text literal, a missing value, and yes or no", () => {
    expect([renderLiteral(""), renderLiteral(null), renderLiteral(undefined)]).toEqual([
      "empty",
      "not set",
      "not set",
    ]);
    expect([renderLiteral(true), renderLiteral(false)]).toEqual(["yes", "no"]);
  });
});

describe("describeTests", () => {
  it("says each comparison and list in words", () => {
    const said = (tests: Parameters<typeof describeTests>[1]) => describeTests("Amount", tests);
    expect(
      [
        [{ op: "<", value: 1000 }],
        [{ op: "<=", value: 1000 }],
        [{ op: ">", value: 1000 }],
        [{ op: ">=", value: 1000 }],
        ["services", "works"],
        "-",
        { not: [true] },
        { not: ["a", "b"] },
        { not: ["a", "b", "c"] },
      ].map((t) => said(t as Parameters<typeof describeTests>[1])),
    ).toEqual([
      "Amount is less than 1,000",
      "Amount is at most 1,000",
      "Amount is more than 1,000",
      "Amount is at least 1,000",
      "Amount is services or works",
      "Amount is set",
      "Amount is not yes",
      "Amount is neither a nor b",
      "Amount is not a, b, or c",
    ]);
  });
});
