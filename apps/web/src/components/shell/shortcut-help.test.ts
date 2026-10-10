import { describe, expect, it } from "vitest";
import { bind } from "@/lib/actions";
import { matchingLines } from "./shortcut-help";

describe("matchingLines", () => {
  const sections = [
    {
      heading: "Anywhere",
      lines: [
        { label: "Keyboard shortcuts", keys: [bind("?")] },
        { label: "Go to My work", keys: [bind("w", { sequence: ["g"] })] },
      ],
    },
    { heading: "On the current row", lines: [{ label: "Take", keys: [bind("t")] }] },
  ];

  it("keeps every line with nothing typed", () => {
    expect(matchingLines(sections, "  ")).toBe(sections);
  });

  it("keeps the lines whose words or keys hold what is typed, however written", () => {
    expect(matchingLines(sections, "MY WORK")).toEqual([
      { heading: "Anywhere", lines: [sections[0]?.lines[1]] },
    ]);
    expect(matchingLines(sections, "g w").map((s) => s.lines.map((l) => l.label))).toEqual([
      ["Go to My work"],
    ]);
    expect(matchingLines(sections, "nothing like it")).toEqual([]);
  });
});
