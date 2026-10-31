import { expect } from "storybook/test";

// The row standard as a story asserts it (docs/interaction-standard.md, VS-1 and VS-2), one helper
// every dense list's stories call, so a list that drifts from it fails: from 768 px a one-line row
// is 44 px and grows only by whole 16 px lines, a two-line row (VS-1a: a title over a line of meta,
// as the Inbox) is 56 px, the title 13 px at 500; below 768 px a row is at least 44 px and its
// title 16 px. Hover and focus change no row's height.

/** The px a computed length names. */
const px = (value: string) => Number.parseFloat(value);

export interface RowShape {
  /**
   * One line, 44 px (VS-1), or a title over a line of meta, 56 px (VS-1a), each with whole 16 px
   * lines more where the row says more.
   */
  lines?: "one" | "two";
  /** Whether the title stands at 500; an ended case's is quieter, at 400. */
  titleWeight?: number;
}

/** What a row breaks of the standard at the width shown, as sentences, none when it holds. */
export function rowProblems(row: HTMLElement, { lines = "one", titleWeight = 500 }: RowShape = {}) {
  const found: string[] = [];
  const name = (row.textContent ?? "").trim().slice(0, 40);
  const height = row.getBoundingClientRect().height;
  const title = row.querySelector<HTMLElement>("[data-row-title]");
  if (!title) return [`${name}: no [data-row-title]`];
  // The title's own words as drawn: the first text inside it, whose element names its size.
  const style = getComputedStyle(firstText(title) ?? title);
  const wide = window.innerWidth >= 768;
  if (wide) {
    if (!wholeLines(height, lines === "two" ? 56 : 44))
      found.push(`${name}: ${height} px, not ${lines === "two" ? 56 : 44} and whole 16 px lines`);
    if (px(style.fontSize) !== 13) found.push(`${name}: title ${style.fontSize}, not 13px`);
    if (Number(style.fontWeight) !== titleWeight)
      found.push(`${name}: title weight ${style.fontWeight}, not ${titleWeight}`);
  } else {
    if (height < 43.5) found.push(`${name}: ${height} px, under 44`);
    if (px(style.fontSize) !== 16) found.push(`${name}: title ${style.fontSize}, not 16px`);
  }
  return found;
}

/** The element holding the first words inside `element`, where a title's size is set on its parts. */
function firstText(element: HTMLElement): HTMLElement | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.textContent?.trim() && node.parentElement?.checkVisibility()
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP,
  });
  return (walker.nextNode()?.parentElement as HTMLElement | null) ?? null;
}

/** `base` px, or `base` and a whole number of 16 px lines. */
const wholeLines = (height: number, base: number) => {
  const extra = (height - base) / 16;
  return extra >= -0.03 && Math.abs(extra - Math.round(extra)) < 0.03;
};

/**
 * Holds every row to the standard, and to the same height focused as at rest (VS-1: no row grows
 * on hover, focus, or selection; a story's pointer cannot hover, so focus stands for it).
 */
export async function expectRows(rows: readonly HTMLElement[], shape: RowShape = {}) {
  await expect(rows.length).toBeGreaterThan(0);
  const found = rows.flatMap((row) => rowProblems(row, shape));
  for (const row of rows) {
    const rest = row.getBoundingClientRect().height;
    row.focus();
    const focused = row.getBoundingClientRect().height;
    row.blur();
    if (focused !== rest)
      found.push(`${row.textContent?.slice(0, 40)}: ${rest} px, ${focused} focused`);
  }
  await expect(found).toEqual([]);
}
