import { CSV_BOM, type CsvValue, csvCell, csvFile } from "@ofrecord/schemas/csv";
import { describe, expect, it } from "vitest";
import { parseCsv } from "../testing/audit-scenario.ts";

describe("csvCell", () => {
  it("leaves plain text alone", () => {
    expect(csvCell("Ana Ruiz")).toBe("Ana Ruiz");
    expect(csvCell("2026-05-03T14:05:00.000Z")).toBe("2026-05-03T14:05:00.000Z");
    expect(csvCell("")).toBe("");
  });

  it("quotes commas, quotes, and line breaks, doubling inner quotes (RFC 4180)", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "yes"')).toBe('"say ""yes"""');
    expect(csvCell("one\ntwo")).toBe('"one\ntwo"');
    expect(csvCell("one\r\ntwo")).toBe('"one\r\ntwo"');
  });

  it("prefixes text a spreadsheet would run as a formula with an apostrophe", () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("\rcmd")).toBe('"\'\rcmd"');
    expect(csvCell("＝1+1")).toBe("'＝1+1");
    expect(csvCell("a=b")).toBe("a=b");
  });

  it("writes numbers as they are, including negatives", () => {
    expect(csvCell(-25000)).toBe("-25000");
    expect(csvCell(1.5)).toBe("1.5");
    expect(csvCell(0)).toBe("0");
    expect(() => csvCell(Number.NaN)).toThrow();
  });

  it("writes null and undefined empty, booleans as words", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(false)).toBe("false");
  });

  it("joins arrays with semicolons and treats the result as text", () => {
    expect(csvCell(["a", "b", "c"])).toBe("a;b;c");
    expect(csvCell([])).toBe("");
    expect(csvCell(["=x", "y"])).toBe("'=x;y");
    expect(csvCell(["a,b", "c"])).toBe('"a,b;c"');
  });
});

/** A column per name, each reading the row's cell of that name. */
const byName = (names: string[]) =>
  names.map((name) => ({ name, value: (r: Record<string, CsvValue>) => r[name] }));

describe("csvFile", () => {
  it("writes the BOM, a header, and CRLF-terminated rows in column order", () => {
    const out = csvFile(byName(["case_number", "sequence", "sentence", "evidence_ids"]), [
      {
        sequence: 1,
        case_number: 7,
        sentence: "Case started by Ana Ruiz via web.",
        evidence_ids: ["e1"],
      },
      {
        case_number: 7,
        sequence: 2,
        sentence: 'Approval: "Approve", by Sam Lee.',
        evidence_ids: [],
      },
    ]);
    expect(out).toBe(
      `${CSV_BOM}case_number,sequence,sentence,evidence_ids\r\n` +
        "7,1,Case started by Ana Ruiz via web.,e1\r\n" +
        '7,2,"Approval: ""Approve"", by Sam Lee.",\r\n',
    );
  });

  it("writes only the header for no rows, escaping it as a cell", () => {
    expect(csvFile(byName(["a", "b,c", "=d"]), [])).toBe(`${CSV_BOM}a,"b,c",'=d\r\n`);
  });

  it("parses back to the same cells with a strict RFC 4180 reader", () => {
    const rows = [
      { a: "plain", b: "with, comma", c: 'q "x"', d: "multi\r\nline" },
      { a: "=1+1", b: -3, c: null, d: true },
    ];
    const parsed = parseCsv(csvFile(byName(["a", "b", "c", "d"]), rows).slice(1));
    expect(parsed).toEqual([
      ["a", "b", "c", "d"],
      ["plain", "with, comma", 'q "x"', "multi\r\nline"],
      ["'=1+1", "-3", "", "true"],
    ]);
  });
});
