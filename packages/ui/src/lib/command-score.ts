/*!
 * @license
 * Ported from cmdk 1.1.1's command-score.ts (https://github.com/pacocoursey/cmdk). The algorithm
 * and its constants are unchanged; the port adds types. cmdk's licence:
 *
 * MIT License
 *
 * Copyright (c) 2022 Paco Coursey
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// A continuous match of characters scores 1: this character matches, and either it starts the
// string or the one before it matched too.
const SCORE_CONTINUE_MATCH = 1;
// A new match at the start of a word scores better than one elsewhere, since people type the
// starts of words; a word after a space slightly better than one after a slash, bracket, or hyphen.
const SCORE_SPACE_WORD_JUMP = 0.9;
const SCORE_NON_SPACE_WORD_JUMP = 0.8;
// Any other match is poor, and counted for completeness.
const SCORE_CHARACTER_JUMP = 0.17;
// Two transposed letters are penalized heavily: "ouch" before "curtain" for "uc".
const SCORE_TRANSPOSITION = 0.1;
// Each skipped character costs a little: "bad" before "bard" for "bd".
const PENALTY_SKIPPED = 0.999;
// A match in the same case beats one in another case by a little: "HTML" before "haml" for "HM".
const PENALTY_CASE_MISMATCH = 0.9999;
// A string longer than what was typed costs a little, once: "html" before "html5" for "html".
const PENALTY_NOT_COMPLETE = 0.99;

const IS_GAP_REGEXP = /[\\/_+.#"@[({&]/;
const COUNT_GAPS_REGEXP = /[\\/_+.#"@[({&]/g;
const IS_SPACE_REGEXP = /[\s-]/;
const COUNT_SPACE_REGEXP = /[\s-]/g;

function scoreFrom(
  string: string,
  abbreviation: string,
  lowerString: string,
  lowerAbbreviation: string,
  stringIndex: number,
  abbreviationIndex: number,
  memo: Map<string, number>,
): number {
  if (abbreviationIndex === abbreviation.length) {
    return stringIndex === string.length ? SCORE_CONTINUE_MATCH : PENALTY_NOT_COMPLETE;
  }
  const key = `${stringIndex},${abbreviationIndex}`;
  const known = memo.get(key);
  if (known !== undefined) return known;

  const abbreviationChar = lowerAbbreviation.charAt(abbreviationIndex);
  let index = lowerString.indexOf(abbreviationChar, stringIndex);
  let highScore = 0;
  while (index >= 0) {
    let score = scoreFrom(
      string,
      abbreviation,
      lowerString,
      lowerAbbreviation,
      index + 1,
      abbreviationIndex + 1,
      memo,
    );
    if (score > highScore) {
      if (index === stringIndex) {
        score *= SCORE_CONTINUE_MATCH;
      } else if (IS_GAP_REGEXP.test(string.charAt(index - 1))) {
        score *= SCORE_NON_SPACE_WORD_JUMP;
        const wordBreaks = string.slice(stringIndex, index - 1).match(COUNT_GAPS_REGEXP);
        if (wordBreaks && stringIndex > 0) score *= PENALTY_SKIPPED ** wordBreaks.length;
      } else if (IS_SPACE_REGEXP.test(string.charAt(index - 1))) {
        score *= SCORE_SPACE_WORD_JUMP;
        const spaceBreaks = string.slice(stringIndex, index - 1).match(COUNT_SPACE_REGEXP);
        if (spaceBreaks && stringIndex > 0) score *= PENALTY_SKIPPED ** spaceBreaks.length;
      } else {
        score *= SCORE_CHARACTER_JUMP;
        if (stringIndex > 0) score *= PENALTY_SKIPPED ** (index - stringIndex);
      }
      if (string.charAt(index) !== abbreviation.charAt(abbreviationIndex)) {
        score *= PENALTY_CASE_MISMATCH;
      }
    }

    if (
      (score < SCORE_TRANSPOSITION &&
        lowerString.charAt(index - 1) === lowerAbbreviation.charAt(abbreviationIndex + 1)) ||
      // A doubled letter typed once still matches.
      (lowerAbbreviation.charAt(abbreviationIndex + 1) ===
        lowerAbbreviation.charAt(abbreviationIndex) &&
        lowerString.charAt(index - 1) !== lowerAbbreviation.charAt(abbreviationIndex))
    ) {
      const transposed = scoreFrom(
        string,
        abbreviation,
        lowerString,
        lowerAbbreviation,
        index + 1,
        abbreviationIndex + 2,
        memo,
      );
      if (transposed * SCORE_TRANSPOSITION > score) score = transposed * SCORE_TRANSPOSITION;
    }

    if (score > highScore) highScore = score;
    index = lowerString.indexOf(abbreviationChar, index + 1);
  }

  memo.set(key, highScore);
  return highScore;
}

/** Lowercase, with every space character and hyphen as a space, so they match each other. */
const formatInput = (string: string) => string.toLowerCase().replace(COUNT_SPACE_REGEXP, " ");

/**
 * How well `abbreviation`, as typed, matches `string` and its `keywords`: 0 for no match, up to 1
 * for the whole string typed in order.
 */
export function commandScore(
  string: string,
  abbreviation: string,
  keywords: readonly string[] = [],
): number {
  const text = keywords.length > 0 ? `${string} ${keywords.join(" ")}` : string;
  return scoreFrom(
    text,
    abbreviation,
    formatInput(text),
    formatInput(abbreviation),
    0,
    0,
    new Map(),
  );
}

export interface Scored {
  label: string;
  keywords?: readonly string[] | undefined;
}

/**
 * The items of each group that match `query`, best first, and the groups by their best item, as
 * cmdk orders them; a group with none is left out. An empty query keeps every item and the groups'
 * order. An `unfiltered` group, found elsewhere, is kept as it is, even empty, after the rest.
 */
export function rankGroups<
  Item extends Scored,
  Group extends { items: readonly Item[]; unfiltered?: boolean },
>(groups: readonly Group[], query: string): Group[] {
  const typed = query.trim();
  if (typed === "") return groups.filter((group) => group.items.length > 0 || group.unfiltered);
  const ranked = groups
    .filter((group) => !group.unfiltered)
    .map((group) => {
      const scored = group.items
        .map((item) => ({ item, score: commandScore(item.label, typed, item.keywords) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score);
      return { group: { ...group, items: scored.map(({ item }) => item) }, best: scored[0]?.score };
    })
    .filter((entry): entry is typeof entry & { best: number } => entry.best !== undefined)
    .sort((a, b) => b.best - a.best)
    .map(({ group }) => group);
  return [...ranked, ...groups.filter((group) => group.unfiltered)];
}
