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

/** How much a keyword's match counts against the same match in the label, as Linear weighs them. */
const KEYWORD_WEIGHT = 0.85;

/**
 * How well `abbreviation`, as typed, matches `string` or one of its `keywords`, each scored alone:
 * 0 for no match, up to 1 for the whole string typed in order; a keyword's score counts 0.85 of a
 * label's, but a keyword typed whole scores 1, so "start" finds New case above an order that holds
 * the word. Items tied on it rank by their label's own score (`rankGroups`). Linear joins the label
 * and its keywords in one string; scored apart, scattered letters never span a label and its keyword
 * (review ruling 2), but words typed whole, in order, that each start a word of either are also
 * scored on them joined (`rankGroups`), as Linear's `scoreAction` scores its secondary string.
 */
export function commandScore(
  string: string,
  abbreviation: string,
  keywords: readonly string[] = [],
): number {
  const typed = formatInput(abbreviation);
  const score = (text: string) =>
    scoreFrom(text, abbreviation, formatInput(text), typed, 0, 0, new Map());
  return Math.max(
    score(string),
    ...keywords.map((k) => (formatInput(k) === typed ? 1 : score(k) * KEYWORD_WEIGHT)),
  );
}

export interface Scored {
  label: string;
  keywords?: readonly string[] | undefined;
  /**
   * Found by the starts of its words alone (`startsWords`), as a filter's value should never answer
   * a word typed for something else.
   */
  strict?: boolean | undefined;
}

/** The words of `text`, lowercase, split at anything not a letter or a digit. */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Whether every word typed starts a word of the item's label or keywords: "cour" in "Courier
 * account", not "courier" spread across "From: Jonah Whitlock of Quillon County Youth Works".
 */
export function startsWords(item: Scored, query: string): boolean {
  const typed = wordsOf(query);
  const words = wordsOf([item.label, ...(item.keywords ?? [])].join(" "));
  return typed.length > 0 && typed.every((t) => words.some((w) => w.startsWith(t)));
}

/**
 * A group of items: `unfiltered` ones were found elsewhere (the server's search) and stay as they
 * are; a `trailing` one comes last whatever is typed, as "Search all cases for …" does.
 */
interface RankedGroup<Item extends Scored> {
  /** The group's name, by which `hold` keeps its place. */
  value?: string;
  items: readonly Item[];
  unfiltered?: boolean | undefined;
  trailing?: boolean | undefined;
}

/**
 * Whether every word typed lies, its letters in order, inside one word of the item's label or
 * keywords: "snz" in "Snoozed", never "courier" spread across a filter's several words.
 */
function withinWords(item: Scored, query: string): boolean {
  const words = wordsOf([item.label, ...(item.keywords ?? [])].join(" "));
  const inOrder = (word: string, typed: string) => {
    let at = 0;
    for (const letter of word) if (letter === typed[at]) at += 1;
    return at === typed.length;
  };
  return wordsOf(query).every((t) => words.some((w) => inOrder(w, t)));
}

/** How far a strict item found only inside a word ranks below one found by its words' starts. */
const INSIDE_WORD = 0.1;

/**
 * The least score that counts as a match by itself (Linear's minimum applicability score); below it
 * an item needs a rescue, and with cmdk's constants any jump inside a word already scores less.
 */
const LEAST = 0.24;

/**
 * Whether an item scoring under LEAST still matches: by the starts of its words, by the query as a
 * substring of its label or a keyword once three characters are typed, or by each typed word inside
 * one of its words, as Linear's fuzzy fallback finds "apr" in "Approve".
 */
function rescued(item: Scored, query: string, starts: boolean): boolean {
  if (starts || withinWords(item, query)) return true;
  const typed = formatInput(query);
  return (
    typed.length >= 3 &&
    [item.label, ...(item.keywords ?? [])].some((text) => formatInput(text).includes(typed))
  );
}

/**
 * The items of each group that match `query`, best first, and the groups in three bands, as Linear
 * ranks an issue whose words match above a command that matches by scattered letters: the groups
 * whose best item starts the words typed, by that item's score as cmdk orders them; then those
 * found elsewhere; then the groups whose items match by letters inside one word, or by a substring
 * once three letters are typed; a trailing group last. An item matches at a score of 0.24 or more,
 * or below it only through a rescue (`rescued`), ranked by its low score. A strict item matches by
 * the starts of its words, or, ranked low, by letters inside one word. Items tied rank by their
 * label's own score, and groups tied by their best item's, so of two holding a keyword typed whole,
 * the one whose label also matches leads ("invite": Invite people above Members). A group with
 * none is left out. An empty query keeps every item and the groups' order; a group found elsewhere
 * is kept even empty. With `hold`, the groups named there keep that order, a trailing one
 * included, and any other arrives after them all, so nothing moves under a reader who moved the
 * highlight (Slack's rule).
 */
export function rankGroups<Item extends Scored, Group extends RankedGroup<Item>>(
  groups: readonly Group[],
  query: string,
  hold?: readonly string[],
): Group[] {
  const typed = query.trim();
  if (typed === "") return groups.filter((group) => group.items.length > 0 || group.unfiltered);
  const scoreOf = (item: Item) => {
    const parts = commandScore(item.label, typed, item.keywords);
    const starts = startsWords(item, typed);
    // Words typed whole, in order, may span the label and a keyword ("Purchase request Catalog"):
    // the better of the parts and the two joined at a keyword's weight, as Linear's scoreAction
    // takes. A strict item gains it too. Words in another order score only by letters scattered
    // across the joined text, if at all, so they rank low or not at all.
    const score = starts
      ? Math.max(
          parts,
          commandScore([item.label, ...(item.keywords ?? [])].join(" "), typed) * KEYWORD_WEIGHT,
        )
      : parts;
    if (item.strict) {
      if (starts) return score;
      return withinWords(item, typed) ? score * INSIDE_WORD : 0;
    }
    return score >= LEAST || rescued(item, typed, starts) ? score : 0;
  };
  const ranked = groups
    .filter((group) => !group.unfiltered)
    .map((group) => {
      const scored = group.items
        .map((item) => ({ item, score: scoreOf(item) }))
        .filter(({ score }) => score > 0)
        .map((entry) => ({ ...entry, label: commandScore(entry.item.label, typed) }))
        .sort((a, b) => b.score - a.score || b.label - a.label);
      const best = scored[0];
      return {
        group: { ...group, items: scored.map(({ item }) => item) },
        best: best?.score,
        label: best?.label ?? 0,
        words: !!best && startsWords(best.item, typed),
      };
    })
    .filter((entry): entry is typeof entry & { best: number } => entry.best !== undefined)
    .sort((a, b) => b.best - a.best || b.label - a.label);
  const found = groups.filter((group) => group.unfiltered);
  const local = (words: boolean) =>
    ranked.filter((entry) => entry.words === words).map(({ group }) => group);
  const order = [
    ...local(true),
    ...found.filter((g) => !g.trailing),
    ...local(false),
    ...found.filter((g) => g.trailing),
  ];
  if (!hold) return order;
  const at = (g: Group) => (g.value === undefined ? -1 : hold.indexOf(g.value));
  const held = order.filter((g) => at(g) >= 0).sort((a, b) => at(a) - at(b));
  return [...held, ...order.filter((g) => at(g) < 0)];
}
