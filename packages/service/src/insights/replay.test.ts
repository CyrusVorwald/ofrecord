import { describe, expect, it } from "vitest";
import { replaySentence, rowNoun } from "./replay.ts";

describe("what a replay says", () => {
  const none = { added: [], unreadable: [], no_longer_match: [], same_numbers: true };
  it("says the same rows and numbers, or that the counting changed", () => {
    expect(replaySentence(none, 47, rowNoun("cases"))).toBe(
      "Replayed: same 47 cases, same numbers.",
    );
    expect(replaySentence({ ...none, same_numbers: false }, 2, rowNoun("time_to_decide"))).toBe(
      "Replayed: the same decisions, but the numbers differ, so how they are counted has changed.",
    );
  });
  it("names each change plainly, in the rows' own noun", () => {
    expect(
      replaySentence(
        { added: ["c"], unreadable: ["a", "b"], no_longer_match: ["d"], same_numbers: false },
        3,
        rowNoun("cases"),
      ),
    ).toBe(
      "Replayed: 2 cases counted then are not readable now, 1 case no longer matches, and 1 case matches now that did not then.",
    );
    expect(replaySentence({ ...none, unreadable: ["a"] }, 0, rowNoun("draft_outcomes"))).toBe(
      "Replayed: 1 draft counted then is not readable now.",
    );
  });
});
