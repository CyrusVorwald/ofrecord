import { describe, expect, it } from "vitest";
import { diffCounts, lineDiff } from "./text-diff";

describe("lineDiff", () => {
  it("keeps the lines both texts share and marks what one alone has, removed before added", () => {
    const lines = lineDiff("One.\nTwo.\nThree.", "One.\nTwo, changed.\nThree.\nFour.");
    expect(lines).toEqual([
      { kind: "same", text: "One." },
      { kind: "removed", text: "Two." },
      { kind: "added", text: "Two, changed." },
      { kind: "same", text: "Three." },
      { kind: "added", text: "Four." },
    ]);
    expect(diffCounts(lines)).toEqual({ added: 2, removed: 1 });
  });

  it("reads an empty side as no lines, and equal texts as nothing changed", () => {
    expect(lineDiff("", "New.")).toEqual([{ kind: "added", text: "New." }]);
    expect(lineDiff("Old.", "")).toEqual([{ kind: "removed", text: "Old." }]);
    expect(diffCounts(lineDiff("A\nB", "A\nB"))).toEqual({ added: 0, removed: 0 });
  });
});
