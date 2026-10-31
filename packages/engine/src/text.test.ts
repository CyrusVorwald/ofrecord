import { describe, expect, it } from "vitest";
import {
  byCodeUnit,
  canonical,
  count,
  describeApplicability,
  describeTests,
  formatDate,
  formatDateTime,
  formatInstant,
  formatOffset,
  groupDigits,
  humanizeKey,
  literalType,
  lower,
  renderLiteral,
  stop,
} from "./text.ts";

describe("a key nothing names", () => {
  it("reads as words, never as the raw key (principle 10)", () => {
    expect(humanizeKey("expedited-sign-off")).toBe("Expedited sign off");
    expect(humanizeKey("site_visit")).toBe("Site visit");
    expect(humanizeKey("budget")).toBe("Budget");
  });
});

describe("a moment in a meeting", () => {
  it("prints minutes and seconds, and hours only past the first", () => {
    expect(formatOffset(0)).toBe("0:00");
    expect(formatOffset(245_999)).toBe("4:05");
    expect(formatOffset(3_729_000)).toBe("1:02:09");
    expect(formatOffset(-5)).toBe("0:00");
  });
});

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
    // On a 12-hour reader's clock (wave 7, review S11).
    expect(formatDateTime(at, undefined, "12h")).toBe("3 May 2026, 2:05 pm UTC");
    expect(formatDateTime(new Date("2026-01-09T00:30:00Z"), "UTC", "12h")).toBe(
      "9 January 2026, 12:30 am UTC",
    );
    expect(formatDateTime(new Date("2026-05-03T23:30:00-05:00"))).toBe("4 May 2026, 04:30 UTC");
  });

  it("names every month", () => {
    const months = Array.from({ length: 12 }, (_, m) => formatDate(new Date(Date.UTC(2026, m, 1))));
    expect(months.map((d) => d.split(" ")[1])).toEqual([
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ]);
  });
});

describe("canonical JSON", () => {
  it("sorts keys by code unit at every depth and lays the text out as JSON.stringify does", () => {
    const value = { b: 1, a: { d: [3, { z: true, y: null }], c: "x" }, "10": 0, "9": 0, B: 2 };
    expect(canonical(value, 2)).toBe(
      [
        "{",
        '  "10": 0,',
        '  "9": 0,',
        '  "B": 2,',
        '  "a": {',
        '    "c": "x",',
        '    "d": [',
        "      3,",
        "      {",
        '        "y": null,',
        '        "z": true',
        "      }",
        "    ]",
        "  },",
        '  "b": 1',
        "}",
      ].join("\n"),
    );
    expect(canonical(value)).toBe(
      '{"10":0,"9":0,"B":2,"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}',
    );
  });

  it("gives the same text whatever the insertion order", () => {
    expect(canonical({ a: 1, b: { c: 2, d: 3 } })).toBe(canonical({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it("orders keys by UTF-16 code unit, not by locale", () => {
    const text = canonical({ é: 1, z: 2, Z: 3, "\u{1F600}": 4, "\uFF21": 5 });
    expect(Object.keys(JSON.parse(text))).toEqual(["Z", "z", "é", "\u{1F600}", "\uFF21"]);
  });

  it("writes empty containers, escapes strings, and prints numbers as ECMAScript does", () => {
    expect(canonical({ a: [], b: {}, c: 'q"\n\u2028', d: -0, e: 1.5e-7, f: 1e21 }, 2)).toBe(
      '{\n  "a": [],\n  "b": {},\n  "c": "q\\"\\n\u2028",\n  "d": 0,\n  "e": 1.5e-7,\n  "f": 1e+21\n}',
    );
    expect(canonical("x")).toBe('"x"');
    expect(canonical(null)).toBe("null");
  });

  it("applies toJSON and drops what JSON drops, as JSON.stringify does", () => {
    const value = { at: new Date(0), gone: undefined, f: () => 1, list: [undefined, 1] };
    expect(canonical(value)).toBe(JSON.stringify({ at: new Date(0), list: [null, 1] }));
    expect(canonical(Object.assign(Object.create(null), { b: 1, a: 2 }))).toBe('{"a":2,"b":1}');
    expect(() => canonical(undefined)).toThrow(TypeError);
  });
});

describe("words", () => {
  it("orders by code unit, and writes a value with its keys sorted, arrays kept in order", () => {
    expect(["b", "a", "B", "a"].sort(byCodeUnit)).toEqual(["B", "a", "a", "b"]);
    expect(byCodeUnit("a", "a")).toBe(0);
    expect(canonical([{ b: 1, a: [2, { d: 3, c: 4 }] }])).toBe('[{"a":[2,{"c":4,"d":3}],"b":1}]');
  });

  it("names a literal's type, lowers a name only where its first word is a plain word, and ends a sentence once", () => {
    expect([1, true, "x"].map(literalType)).toEqual(["a number", "yes or no", "text"]);
    expect(lower("User GUIDE")).toBe("user GUIDE");
    expect(lower("Quote")).toBe("quote");
    expect(lower("Purchase-order form")).toBe("purchase-order form");
    expect(lower("Contract, not a subaward")).toBe("contract, not a subaward");
    const kept = ["NDA", "SOWs", "W-9", "I-9 form", "W9", "SF-424", "1099-NEC", "eSign form"];
    for (const name of [...kept, "McKinsey report"]) expect(lower(name)).toBe(name);
    expect(stop("Done. Really")).toBe("Done. Really.");
    expect(stop("Done?")).toBe("Done?");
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

  it("groups a numeral of a million digits", () => {
    const numeral = "9".repeat(1_000_000);
    const grouped = groupDigits(numeral);
    expect(grouped.split(",")).toHaveLength(333_334);
    expect(grouped.replaceAll(",", "")).toBe(numeral);
  });

  it("counts a noun with its number grouped, singular for one alone", () => {
    expect(count(1, "case")).toBe("1 case");
    expect(count(0, "case")).toBe("0 cases");
    expect(count(12355, "case")).toBe("12,355 cases");
    expect(count(1000, "entry", "entries")).toBe("1,000 entries");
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
      "Amount is no or not set",
      "Amount is neither a nor b",
      "Amount is not a, b, or c",
    ]);
  });
});

describe("applicability in words", () => {
  const names = {
    attributes: { start: "Start", amount: "Amount" },
    tables: { risk: "Vendor risk" },
  };
  const day = { date: "2026-05-01" };
  const say = (is: Parameters<typeof describeTests>[1]) => describeTests("Start", is);

  it("says a day, its order, and a range in one phrase", () => {
    const tests = [
      [day],
      [{ op: "<", value: day }],
      [{ op: "<=", value: day }],
      [{ op: ">", value: day }],
      [{ op: ">=", value: day }],
      [{ from: day, to: { date: "2026-05-31" } }],
      [{ from: day, to: { date: "2026-05-31" }, open: ["from", "to"] }],
      [{ from: 0, to: 10, open: ["from"] }],
      [{ from: 0, to: 10, open: ["to"] }],
    ] as Parameters<typeof describeTests>[1][];
    expect(tests.map(say)).toEqual([
      "Start is 1 May 2026",
      "Start is before 1 May 2026",
      "Start is on or before 1 May 2026",
      "Start is after 1 May 2026",
      "Start is on or after 1 May 2026",
      "Start is from 1 May 2026 to 31 May 2026",
      "Start is from 2 May 2026 to 30 May 2026",
      "Start is from 0 (not included) to 10",
      "Start is from 0 to 10 (not included)",
    ]);
    expect(renderLiteral({ date: "2026-02-30" })).toBe("2026-02-30");
  });

  it("says not by negating each test inside it", () => {
    const not = (is: Parameters<typeof describeTests>[1]) =>
      describeApplicability({ not: { all: [{ attribute: "start", is }] } }, names);
    expect([not("-"), not([null]), not(["a"]), not(["a", "b"]), not({ not: ["a"] })]).toEqual([
      "Start is not set",
      "Start is set",
      "Start is not set to a",
      "Start is neither a nor b",
      "Start is a",
    ]);
    expect(
      describeApplicability(
        {
          not: {
            any: [
              { table: "risk", is: ["high"] },
              { table: "gone", is: "-" },
            ],
          },
        },
        names,
      ),
    ).toBe("Vendor risk is not set to high and gone is not set");
  });
});
