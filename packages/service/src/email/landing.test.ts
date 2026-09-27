import { describe, expect, it } from "vitest";
import { fileSizeText, fileText } from "../documents/files.ts";
import { without } from "./landing.ts";

describe("without", () => {
  const missing = ["The quote is missing.", "2 more justifications are missing."];

  it("drops the missing sentences and the space that joined them", () => {
    expect(
      without(
        `Anyone with Finance can decide. ${missing.join(" ")} It is due on 3 May 2026.`,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(without(`Anyone with Finance can decide. ${missing.join(" ")}`, missing)).toBe(
      "Anyone with Finance can decide.",
    );
    expect(without(`${missing.join(" ")} It is due on 3 May 2026.`, missing)).toBe(
      "It is due on 3 May 2026.",
    );
    expect(without(missing.join(" "), missing)).toBe("");
  });

  it("collapses the spaces left behind and any doubled in the explanation, and trims", () => {
    expect(
      without(
        `  Anyone with Finance  can decide.  ${missing[0]}   It is due on 3 May 2026. ${missing[1]} `,
        missing,
      ),
    ).toBe("Anyone with Finance can decide. It is due on 3 May 2026.");
    expect(without("Anyone with Finance  can decide. ", [])).toBe(
      "Anyone with Finance can decide.",
    );
  });

  it("leaves an explanation with nothing missing, or without those sentences, as it is", () => {
    expect(without("Anyone with Finance can decide.", [])).toBe("Anyone with Finance can decide.");
    expect(without("Anyone with Finance can decide.", missing)).toBe(
      "Anyone with Finance can decide.",
    );
  });
});

describe("a file as the page names it", () => {
  it("says its kind from a closed list and its size in units of 1024", () => {
    expect(fileText("application/pdf", 245_760)).toBe("PDF, 240 KB");
    expect(fileText("text/plain; charset=utf-8", 24)).toBe("Text, 24 bytes");
    expect(fileText("application/x-unknown", 1)).toBe("File, 1 byte");
    expect(fileSizeText(2.44 * 1024 * 1024)).toBe("2.4 MB");
    expect(fileSizeText(32 * 1024 * 1024)).toBe("32 MB");
  });
});
