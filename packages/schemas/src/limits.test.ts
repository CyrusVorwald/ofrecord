import { describe, expect, it } from "vitest";
import { fileName, MAX_NAME_LENGTH } from "./limits.ts";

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
