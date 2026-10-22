import { describe, expect, it } from "vitest";
import { headerText } from "./text.ts";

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
