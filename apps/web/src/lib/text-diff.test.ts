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

  it("keeps the lines both texts start and end with as they are, aligning only between (review S5)", () => {
    const long = Array.from({ length: 3000 }, (_, i) => `Line ${i}.`);
    const edited = [...long.slice(0, 1500), "A new line.", ...long.slice(1500)];
    const lines = lineDiff(long.join("\n"), edited.join("\n"));
    expect(lines.filter((l) => l.kind !== "same")).toEqual([
      { kind: "added", text: "A new line." },
    ]);
    expect(lines).toHaveLength(3001);
  });
});
