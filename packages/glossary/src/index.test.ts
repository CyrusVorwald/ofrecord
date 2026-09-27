import { describe, expect, it } from "vitest";
import { bannedPattern, bannedWords, findBannedWord } from "./index.ts";

describe("the banned-word list", () => {
  it("is read from docs/glossary.md", () => {
    expect(bannedWords()).toEqual(["step"]);
  });

  it("reads only its own section's table", () => {
    const text = [
      "## Words that never appear on a user-facing surface",
      "",
      "| Banned | Use instead |",
      "|---|---|",
      "| step, stage gate | Requirement |",
      "",
      "## Later",
      "",
      "| Term | Definition |",
      "|---|---|",
      "| other | not banned |",
    ].join("\n");
    expect(bannedWords(text)).toEqual(["step", "stage gate"]);
  });

  it("refuses a glossary without the table", () => {
    expect(() => bannedWords("# Glossary\n")).toThrow(/not found/);
  });
});

describe("a match", () => {
  const pattern = bannedPattern(["step", "stage gate"]);

  it("finds a banned word standing alone, in either number and any case", () => {
    expect(findBannedWord("The next step is approval.", pattern)).toBe("step");
    expect(findBannedWord("Three Steps remain.", pattern)).toBe("Step");
    expect(findBannedWord("A stage-gate review.", pattern)).toBe("stage-gate");
    expect(findBannedWord("The Step's owner.", pattern)).toBe("Step");
  });

  it("finds it joined by hyphens to other words", () => {
    for (const [text, word] of [
      ["A multi-step form.", "step"],
      ["A two-step check.", "step"],
      ["Step-by-step help.", "Step"],
    ] as const) {
      expect(findBannedWord(text, pattern), text).toBe(word);
    }
  });

  it("ignores a word that only contains it, a CSS class, or a path", () => {
    for (const text of [
      "The stepper shows progress.",
      "It stepped aside.",
      "It went stepwise, by a footstep, with a stepparent.",
      "2-step",
      'class="step-2 mt-4"',
      "/api/v1/step",
      "md:step",
      "A Requirement, a Decision, and a design token.",
      "transition-all duration-150",
    ]) {
      expect(findBannedWord(text, pattern), text).toBeNull();
    }
  });
});
