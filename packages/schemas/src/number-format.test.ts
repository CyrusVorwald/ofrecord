import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { minorUnits } from "./currency.ts";
import { formatNumber, groupDigits } from "./number-format.ts";

describe("grouping a numeral", () => {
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

  it("groups a numeral of a million digits", () => {
    const numeral = "9".repeat(1_000_000);
    const grouped = groupDigits(numeral);
    expect(grouped.split(",")).toHaveLength(333_334);
    expect(grouped.replaceAll(",", "")).toBe(numeral);
  });
});

describe("a value at its decimal places", () => {
  it.each([
    ["1250.5", 2, "1,250.50"],
    ["1250.5", 0, "1,251"],
    ["1250.555", 2, "1,250.56"],
    ["999.995", 2, "1,000.00"],
    ["-0.004", 2, "0.00"],
    ["-1234567.505", 2, "-1,234,567.51"],
    ["12500", 4, "12,500.0000"],
    ["0.5", 0, "1"],
    ["-0.5", 0, "-1"],
    ["0.49", 0, "0"],
  ])("shows %s with %i places as %s", (value, places, shown) => {
    expect(formatNumber(value, { decimal_places: places })).toBe(shown);
  });

  it("rounds the numeral as written, half away from zero, where toFixed rounds the double", () => {
    // 1.005 is held as 1.00499999999999989..., which toFixed rounds down.
    expect((1.005).toFixed(2)).toBe("1.00");
    expect(formatNumber(1.005, { decimal_places: 2 })).toBe("1.01");
    expect(formatNumber(1250.555, { decimal_places: 2 })).toBe("1,250.56");
  });

  it("expands an exponent only when it rounds or pads", () => {
    expect(formatNumber(1e21)).toBe("1e+21");
    expect(formatNumber(1e-7)).toBe("1e-7");
    expect(formatNumber(1e21, { decimal_places: 0 })).toBe("1,000,000,000,000,000,000,000");
    expect(formatNumber(1.5e21, { decimal_places: 1 })).toBe("1,500,000,000,000,000,000,000.0");
    expect(formatNumber(1e-7, { decimal_places: 2 })).toBe("0.00");
    expect(formatNumber(-2.5e-7, { decimal_places: 4 })).toBe("0.0000");
  });

  it("shows a number as typed when no places are set", () => {
    expect(formatNumber(12500)).toBe("12,500");
    expect(formatNumber(-0.125)).toBe("-0.125");
    expect(formatNumber("1250.5")).toBe("1,250.5");
  });

  it.each([5, 1.5, -1, Number.NaN])(
    "ignores %s places, as a stored setting outside 0 to 4",
    (p) => {
      expect(formatNumber(1250.555, { decimal_places: p })).toBe("1,250.555");
    },
  );

  it("gives back what is not a numeral as it is", () => {
    expect(formatNumber("abc", { decimal_places: 2 })).toBe("abc");
    expect(formatNumber(Number.NaN, { decimal_places: 2 })).toBe("NaN");
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe("Infinity");
  });
});

describe("an amount with its currency", () => {
  it.each([
    ["1250.5", "USD", undefined, "1,250.50 USD"],
    ["10.555", "USD", undefined, "10.555 USD"],
    ["10.555", "USD", 2, "10.56 USD"],
    ["1250.50", "USD", 0, "1,251 USD"],
    ["1250", "JPY", undefined, "1,250 JPY"],
    ["1250", "JPY", 2, "1,250.00 JPY"],
    ["1.2", "BHD", undefined, "1.200 BHD"],
    ["30000", "USD", undefined, "30,000.00 USD"],
  ])("shows %s %s with %s places as %s", (amount, currency, places, shown) => {
    expect(formatNumber(amount, { currency, decimal_places: places })).toBe(shown);
  });

  it("pads only a plain numeral, and gives back anything else as it is with its code", () => {
    expect(formatNumber(1e21, { currency: "USD" })).toBe("1e+21 USD");
    expect(formatNumber(1e-7, { currency: "USD" })).toBe("1e-7 USD");
    expect(formatNumber(Number.NaN, { currency: "USD" })).toBe("NaN USD");
  });

  it("pads to two places and names no code for an amount without one", () => {
    expect(formatNumber("12.5", { currency: "" })).toBe("12.50");
  });
});

/** "123.45" as a whole number of units of 10^-scale, so two numerals compare exactly. */
const scaled = (numeral: string, scale: number): bigint => {
  const negative = numeral.startsWith("-");
  const [whole = "0", fraction = ""] = numeral.replace(/^-/, "").replaceAll(",", "").split(".");
  const units = BigInt(whole + fraction.padEnd(scale, "0").slice(0, scale));
  return negative ? -units : units;
};

const numeral = fc
  .tuple(
    fc.boolean(),
    fc.stringMatching(/^(0|[1-9]\d{0,14})$/),
    fc.option(fc.stringMatching(/^\d{1,8}$/), { nil: undefined }),
  )
  .map(
    ([negative, whole, fraction]) =>
      `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`,
  );

describe("its properties", () => {
  it("rounds to within half a unit of the last place, away from zero on a tie", async () => {
    await fc.assert(
      fc.property(numeral, fc.integer({ min: 0, max: 4 }), (value, places) => {
        const shown = formatNumber(value, { decimal_places: places });
        expect(shown.split(".")[1]?.length ?? 0).toBe(places);
        // Compared at ten times the places' scale, plus the input's own fraction.
        const scale = places + 9;
        const half = 5n * 10n ** BigInt(scale - places - 1);
        const gap = scaled(shown, scale) - scaled(value, scale);
        const distance = gap < 0n ? -gap : gap;
        expect(distance <= half).toBe(true);
        if (distance === half) expect(gap < 0n).toBe(value.startsWith("-"));
      }),
    );
  });

  it("shows an amount with no places set as the currency's own text always has", async () => {
    const before = (amount: string, currency: string) => {
      const [whole, fraction = ""] = amount.split(".");
      const places = minorUnits(currency);
      const shown = fraction.length < places ? `${whole}.${fraction.padEnd(places, "0")}` : amount;
      return `${groupDigits(shown)} ${currency}`;
    };
    const amount = numeral.map((n) => n.replace(/^-/, ""));
    const currency = fc.constantFrom("USD", "JPY", "BHD", "CLF", "EUR");
    await fc.assert(
      fc.property(amount, currency, (a, c) => {
        expect(formatNumber(a, { currency: c })).toBe(before(a, c));
      }),
    );
  });
});
