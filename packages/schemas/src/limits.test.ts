import { describe, expect, it } from "vitest";
import {
  API_BODY_LIMIT,
  EMAIL_COMMENT_LIMIT,
  EMAIL_DECISION_LIMIT,
  EMAIL_UPLOAD_LIMIT,
  FORM_BODY_LIMIT,
  fileName,
  IMPORT_MAX_CELLS,
  importTooLarge,
  importWeight,
  MAX_NAME_LENGTH,
} from "./limits.ts";

it("limits each surface's request body as docs/api-surface.md lists them", () => {
  expect([
    API_BODY_LIMIT,
    FORM_BODY_LIMIT,
    EMAIL_COMMENT_LIMIT,
    EMAIL_DECISION_LIMIT,
    EMAIL_UPLOAD_LIMIT,
  ]).toEqual([4_194_304, 65_536, 185_536, 345_536, 33_899_968]);
});

describe("a file's name as stored", () => {
  it("drops control characters and trims, and names a file left without one", () => {
    expect(fileName(" quote\u0007 v2.pdf\n")).toBe("quote v2.pdf");
    expect(fileName("\t\n")).toBe("file");
  });

  it("keeps a name of 255 as it is, and cuts a longer one keeping its extension", () => {
    const exact = `${"q".repeat(MAX_NAME_LENGTH - 4)}.pdf`;
    expect(fileName(exact)).toBe(exact);
    expect(fileName(`${"q".repeat(300)}.pdf`)).toBe(`${"q".repeat(MAX_NAME_LENGTH - 4)}.pdf`);
    // No extension, or one too long to be one, is cut as text.
    expect(fileName("q".repeat(300))).toBe("q".repeat(MAX_NAME_LENGTH));
    expect(fileName(`${"q".repeat(300)}.${"x".repeat(11)}`)).toHaveLength(MAX_NAME_LENGTH);
    expect(fileName(`${"q".repeat(300)}.${"x".repeat(11)}`).endsWith("q")).toBe(true);
    // An extension holds no space, and the cut leaves no space before it.
    expect(fileName(`${"q".repeat(300)}.p f`)).toBe("q".repeat(MAX_NAME_LENGTH));
    expect(fileName(`${"q ".repeat(150)}.docx`)).toBe(`${"q ".repeat(125).trimEnd()}.docx`);
    expect(fileName(`${"q".repeat(250)}.a.pdf`.padEnd(300, "z"))).toHaveLength(MAX_NAME_LENGTH);
  });

  it("does not split a character in two", () => {
    const cut = fileName(`${"q".repeat(250)}😀😀😀😀.pdf`);
    expect(cut).toBe(`${"q".repeat(250)}.pdf`);
    const early = fileName(`😀${"q".repeat(248)}😀😀😀.pdf`);
    expect(early).toBe(`😀${"q".repeat(248)}.pdf`);
  });
});

describe("an import too large to write in one transaction (records-lists R3-S1)", () => {
  const size = (added: number, replaced: number, rows: number) => ({ added, replaced, rows });
  it("weighs each value added once and each replaced once more", () => {
    expect(importWeight(size(300_000, 0, 3000))).toBe(300_000);
    expect(importWeight(size(300_000, 300_000, 3000))).toBe(600_000);
    expect(importWeight(size(0, 0, 3000))).toBe(0);
  });

  it("allows up to the ceiling, then says what it counts, why, and the rows of a part", () => {
    expect(importTooLarge(size(IMPORT_MAX_CELLS, 0, 1))).toBeNull();
    expect(importTooLarge(size(150_000, 150_000, 1500))).toBeNull();
    expect(importTooLarge(size(0, 0, 5000))).toBeNull();
    expect(importTooLarge(size(500_000, 0, 5000))).toBe(
      "This import counts 500,000 against the 300,000 one import writes at most: each value it writes counts once. Split the file into parts of 3,000 rows or fewer, or map fewer columns.",
    );
    expect(importTooLarge(size(300_000, 300_000, 3000))).toBe(
      "This import counts 600,000 against the 300,000 one import writes at most: each value it writes counts once, and each value it replaces once more. Split the file into parts of 1,500 rows or fewer, or map fewer columns.",
    );
  });
});
