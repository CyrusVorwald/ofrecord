import { describe, expect, it } from "vitest";
import { csvFile } from "../audit-package/csv.ts";
import { readSheet, SheetProblem } from "./csv.ts";

describe("reading a CSV file to import", () => {
  it("reads the header and rows, with quotes, commas, line breaks, and doubled quotes", () => {
    const text =
      'Name,Address,Note\r\nAcme,"1 Main St, Suite 2","Said ""yes""\nthen left"\nBeta,,x\n';
    expect(readSheet(text)).toEqual({
      header: ["Name", "Address", "Note"],
      rows: [
        ["Acme", "1 Main St, Suite 2", 'Said "yes"\nthen left'],
        ["Beta", "", "x"],
      ],
      lines: [2, 3],
    });
  });

  it("drops Excel's byte order mark, trims cells, skips blank rows, and pads short rows", () => {
    const sheet = readSheet("﻿Name , Email\n\n  Ada ,ada@example.org\n,\nBo\n");
    expect(sheet).toEqual({
      header: ["Name", "Email"],
      rows: [
        ["Ada", "ada@example.org"],
        ["Bo", ""],
      ],
      // Numbered as the spreadsheet numbers them, the blank rows counted.
      lines: [3, 5],
    });
  });

  it("names an unnamed column by its place and keeps a long row's extra cells", () => {
    expect(readSheet("Name,\nAda,1,extra")).toEqual({
      header: ["Name", "Column 2"],
      rows: [["Ada", "1", "extra"]],
      lines: [2],
    });
  });

  it("reads Excel's semicolons, and a formula an export guarded as its text", () => {
    expect(readSheet("Name;Amount\nAda;1,5\n'=SUM(A1);'-3")).toEqual({
      header: ["Name", "Amount"],
      rows: [
        ["Ada", "1,5"],
        ["=SUM(A1)", "-3"],
      ],
      lines: [2, 3],
    });
    // A comma in the header keeps commas, whatever semicolons follow.
    expect(readSheet("Name,Note\nAda,a;b").rows).toEqual([["Ada", "a;b"]]);
  });

  it("says why a file cannot be imported", () => {
    const problem = (text: string) => {
      try {
        readSheet(text);
      } catch (error) {
        if (error instanceof SheetProblem) return error.message;
        throw error;
      }
      return null;
    };
    expect(problem("")).toBe("The file is empty.");
    expect(problem("Name\nCaf\uFFFD")).toBe(
      "Some characters in this file could not be read. In Excel, save it as CSV UTF-8 and import it again.",
    );
    expect(problem("Name\n")).toBe("The file has a header row and no rows under it.");
    expect(problem('Name\n"Ada')).toBe("A quoted value is never closed. Check the file's quotes.");
    expect(problem(`${Array.from({ length: 101 }, (_, n) => `c${n}`).join(",")}\nx`)).toBe(
      "A file to import has at most 100 columns.",
    );
    expect(problem(`Name\n${"a\n".repeat(5001)}`)).toBe(
      "A file to import has at most 5,000 rows. This one has 5,001. Split it and import each part.",
    );
  });
});

describe("a list exported, then imported", () => {
  it("reads back every value exactly as it was written, guarded or not (review S3)", () => {
    const values = [
      "=SUM(A1)",
      "'=SUM(A1)",
      "''+1",
      "+1 555 0100",
      "-dash",
      "@mention",
      "\tTab",
      "\rReturn",
      "＝full width",
      "plain",
      "'plain",
      "a=b",
    ];
    const file = csvFile([{ name: "Value", value: (v: string) => v }], values);
    expect(readSheet(file).rows.map((r) => r[0])).toEqual(values);
  });
});
