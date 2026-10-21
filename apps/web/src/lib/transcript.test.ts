import { describe, expect, it } from "vitest";
import { continuesRun, matchesOf, stepMatch } from "./transcript";

const line = (speaker: string | null, text: string, over: object = {}) => ({
  mine: false,
  speaker,
  source: "from Microsoft Teams",
  text,
  ...over,
});

describe("a transcript's runs and finds", () => {
  it("groups one speaker's consecutive lines, and starts again at a gap, a side, or a speaker", () => {
    expect(
      continuesRun([
        line("Dana", "One."),
        line("Dana", "Two."),
        line("Ana", "Three."),
        line("Ana", "Left out", { gap: true }),
        line("Ana", "Four."),
        line("Ana", "Five.", { mine: true }),
        line("Ana", "Six.", { mine: true, live: true }),
      ]),
    ).toEqual([false, true, false, false, false, false, false]);
  });

  it("finds every line with the words, any case, never a gap, and steps through them round", () => {
    const lines = [
      line("Dana", "The quote is late."),
      line("Ana", "Left out of the transcript", { gap: true }),
      line("Ana", "Which QUOTE?"),
    ];
    expect(matchesOf(lines, " quote ")).toEqual([0, 2]);
    expect(matchesOf(lines, "")).toEqual([]);
    expect(stepMatch(2, 0, 1)).toBe(1);
    expect(stepMatch(2, 1, 1)).toBe(0);
    expect(stepMatch(2, 0, -1)).toBe(1);
    expect(stepMatch(0, 0, 1)).toBe(0);
  });
});
