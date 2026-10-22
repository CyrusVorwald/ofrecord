import { describe, expect, it } from "vitest";
import { bind } from "@/lib/actions";
import { helpSections, matchingLines } from "./shortcut-help";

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

describe("helpSections", () => {
  it("lists one action of a name on a key, the one the key presses (S3)", () => {
    const run = () => {};
    const undo = bind("z", { mod: true });
    const sections = helpSections([
      { id: "undo", label: "Undo", key: undo, scope: "global", kind: "soft", run },
      { id: "draft-undo", label: "Undo", key: undo, scope: "page", kind: "soft", rank: 1, run },
      {
        id: "card-close",
        label: "Close card",
        key: bind("Escape"),
        scope: "page",
        kind: "focus",
        run,
      },
    ]);
    expect(sections.map((s) => [s.heading, s.lines.map((l) => l.label)])).toEqual([
      ["On this page", ["Undo", "Close card"]],
    ]);
  });
});
