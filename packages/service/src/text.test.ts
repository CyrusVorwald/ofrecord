import { describe, expect, it } from "vitest";
import { escapeHtml, headerText, unescapeHtml } from "./text.ts";

describe("headerText", () => {
  it("keeps a header on one line, in the order it was written", () => {
    const typed = "Desks\r\nBcc: x\u0085y z w";
    expect(headerText(typed)).toBe("DesksBcc: xyzw");
    for (const mark of ["؜", "‎", "‏", "‪", "‮", "⁦", "⁩"]) expect(headerText(`a${mark}b`)).toBe("ab");
    expect(headerText("a​b﻿c")).toBe("abc");
  });

  it("keeps the joiner emoji are written with, and the non-joiner some scripts need", () => {
    expect(headerText("👩‍👩‍👧")).toBe("👩‍👩‍👧");
    expect(headerText("می‌خواهم")).toBe("می‌خواهم");
  });
});

describe("unescapeHtml", () => {
  it("undoes escapeHtml, and only once", () => {
    const typed = `Fish & chips <b>"Joe's"</b> &lt;`;
    expect(unescapeHtml(escapeHtml(typed))).toBe(typed);
    expect(unescapeHtml("&amp;lt;")).toBe("&lt;");
  });
});
