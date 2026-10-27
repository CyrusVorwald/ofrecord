import { afterEach, describe, expect, it, vi } from "vitest";
import { compareValues, expectedValue, parseValue } from "./compare.ts";

describe("values compared in code", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads the first numeral, its grouping and any currency around it left out", () => {
    for (const [text, value, shown] of [
      ["USD 1,200.00", "1200.00", "1,200.00"],
      ["$1,200.50 due", "1200.50", "1,200.50"],
      ["1200 EUR", "1200", "1,200"],
      ["Total: 12,345,678.9", "12345678.9", "12,345,678.9"],
      ["-40", "-40", "-40"],
      ["3 units at 7", "3", "3"],
    ] as const) {
      expect(parseValue("amount", text), text).toEqual({ value, text: shown });
      expect(parseValue("number", text), text).toEqual({ value, text: shown });
    }
    expect(parseValue("amount", "no figure")).toBeNull();
  });

  it("takes the last of a point and a comma in one numeral as its decimal separator", () => {
    expect(parseValue("amount", "1.200,00 EUR")).toEqual({ value: "1200.00", text: "1,200.00" });
    expect(parseValue("amount", "EUR 12.345.678,9")).toEqual({
      value: "12345678.9",
      text: "12,345,678.9",
    });
    expect(parseValue("amount", "1,200.00")?.value).toBe("1200.00");
  });

  it("reads a date written three ways, and no slashed date or one that does not exist", () => {
    const may3 = { value: String(Date.UTC(2026, 4, 3) / 86_400_000), text: "3 May 2026" };
    for (const text of ["2026-05-03", "on 3 May 2026", "May 3, 2026", "signed 3 may 2026."])
      expect(parseValue("date", text), text).toEqual(may3);
    expect(parseValue("date", "3 September, 2026")?.text).toBe("3 September 2026");
    expect(parseValue("date", "Sep. 3, 2026")?.text).toBe("3 September 2026");
    for (const text of ["03/05/2026", "2026-02-30", "31 June 2026", "3 Smarch 2026", "none"])
      expect(parseValue("date", text), text).toBeNull();
  });

  it("reads the first date written, whichever way it is written (service C-8)", () => {
    expect(parseValue("date", "due 3 May 2026 (filed 2026-01-01)")?.text).toBe("3 May 2026");
    expect(parseValue("date", "filed 2026-01-01, due May 3, 2026")?.text).toBe("1 January 2026");
  });

  it("matches a month by its whole name or three letters, never by a word that begins with one", () => {
    for (const text of ["Junk 5, 2026", "Decimal 3, 2026", "5 Marching 2026", "3 Janu 2026"])
      expect(parseValue("date", text), text).toBeNull();
  });

  it("compares with a currency's amount, a number or rating, and a date or a time's day", () => {
    expect(expectedValue("currency", { amount: "1250.00", currency: "USD" })).toBe("1250.00");
    expect(expectedValue("number", 7)).toBe("7");
    expect(expectedValue("rating", 4)).toBe("4");
    const may3 = Date.UTC(2026, 4, 3) / 86_400_000;
    expect(expectedValue("date", "2026-05-03")).toBe(String(may3));
    expect(expectedValue("timestamp", "2026-05-03T23:59:00Z")).toBe(String(may3));
    expect(expectedValue("timestamp", "2026-05-03T23:59:00-05:00")).toBe(String(may3 + 1));
    // One without an offset is read as UTC, whatever zone the host runs in.
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(expectedValue("timestamp", "2026-05-03T23:59:00")).toBe(String(may3));
    for (const [type, value] of [
      ["text", ""],
      ["text", 12],
      ["number", "12"],
      ["currency", { amount: "x" }],
      ["currency", null],
      ["date", 3],
      ["date", "garbage"],
      ["date", "2026-02-30"],
      ["timestamp", "garbage"],
    ] as const)
      expect(expectedValue(type, value), `${type} ${String(value)}`).toBeNull();
  });

  it("reads a name as written and compares it equal only, ignoring case and spacing", () => {
    expect(parseValue("text", "  Acme   Supplies ")).toEqual({
      value: "acme supplies",
      text: "Acme Supplies",
    });
    expect(parseValue("text", " ")).toBeNull();
    const expected = expectedValue("text", "ACME supplies") as string;
    expect(compareValues("acme supplies", expected, "=")).toBe(true);
    expect(compareValues("acme supply", expected, "=")).toBe(false);
    expect(compareValues("acme supplies", expected, "<")).toBe(false);
  });

  it("holds equality within its margin and widens an inequality by it", () => {
    expect(compareValues("1200", "1250", "=")).toBe(false);
    expect(compareValues("1250", "1250", "=")).toBe(true);
    expect(compareValues("1200", "1250", "=", 50)).toBe(true);
    expect(compareValues("1300", "1250", "=", 49)).toBe(false);
    expect(compareValues("1250", "1250", "<")).toBe(false);
    expect(compareValues("1250", "1250", "<", 1)).toBe(true);
    expect(compareValues("1250", "1250", "<=")).toBe(true);
    expect(compareValues("1251", "1250", "<=")).toBe(false);
    expect(compareValues("1251", "1250", "<=", 1)).toBe(true);
    expect(compareValues("1250", "1250", ">")).toBe(false);
    expect(compareValues("1250", "1250", ">", 1)).toBe(true);
    expect(compareValues("1250", "1250", ">=")).toBe(true);
    expect(compareValues("1249", "1250", ">=")).toBe(false);
    expect(compareValues("1249", "1250", ">=", 1)).toBe(true);
  });

  it("compares decimals exactly at the margin, where binary fractions would miss", () => {
    expect(compareValues("1240.1", "1250.2", "=", 10.1)).toBe(true);
    expect(compareValues("1250.2", "1240.1", "=", 10.1)).toBe(true);
    expect(compareValues("1240.1", "1250.2", "=", 10.09)).toBe(false);
    expect(compareValues("100.7", "90.6", "<=", 10.1)).toBe(true);
    expect(compareValues("-0.5", "0.5", "=", 1)).toBe(true);
    expect(compareValues("1200.00", "1200", "=")).toBe(true);
  });

  it("compares within a margin a number prints in exponent form (service C-8)", () => {
    expect(compareValues("1.0000001", "1", "=", 1e-7)).toBe(true);
    expect(compareValues("1.0000002", "1", "=", 1e-7)).toBe(false);
    expect(compareValues("5", "1", "<", 1e21)).toBe(true);
    expect(compareValues("1000000000000000000002", "1", "<", 1e21)).toBe(false);
  });
});
