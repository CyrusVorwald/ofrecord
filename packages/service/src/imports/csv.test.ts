import { describe, expect, it } from "vitest";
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
    });
  });

  it("names an unnamed column by its place and keeps a long row's extra cells", () => {
    expect(readSheet("Name,\nAda,1,extra")).toEqual({
      header: ["Name", "Column 2"],
      rows: [["Ada", "1", "extra"]],
    });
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
