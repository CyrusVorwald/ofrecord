import { describe, expect, it } from "vitest";
import { fileSizeText, fileText } from "./files.ts";

describe("a file as the page names it", () => {
  it("says its kind from a closed list and its size in units of 1024", () => {
    expect(fileText("application/pdf", 245_760)).toBe("PDF, 240 KB");
    expect(fileText("text/plain; charset=utf-8", 24)).toBe("Text, 24 bytes");
    expect(fileText("application/x-unknown", 1)).toBe("File, 1 byte");
    expect(fileSizeText(2.44 * 1024 * 1024)).toBe("2.4 MB");
    expect(fileSizeText(32 * 1024 * 1024)).toBe("32 MB");
    expect(fileSizeText(1024 * 1024 - 1)).toBe("1 MB");
  });
});
