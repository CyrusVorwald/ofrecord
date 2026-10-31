import { expect, within } from "storybook/test";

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
  /**
   * Controls of 24 px in the row (a member's role chips, VS-1b): past its lines, the row grows by
   * them alone, its padding around its tallest part.
   */
  controls?: boolean;
}

/** What a row breaks of the standard at the width shown, as sentences, none when it holds. */
function rowProblems(
  row: HTMLElement,
  { lines = "one", titleWeight = 500, controls = false }: RowShape = {},
) {
  const name = (row.textContent ?? "").trim().slice(0, 40);
  const title = row.querySelector<HTMLElement>("[data-row-title]");
  if (!title) return [`${name}: no [data-row-title]`];
  // The title's own words as drawn: the first text inside it, whose element names its size.
  const style = getComputedStyle(firstText(title) ?? title);
  const height = row.getBoundingClientRect().height;
  const size = px(style.fontSize);
  const weight = Number(style.fontWeight);
  const base = lines === "two" ? 56 : 44;
  const wide = window.innerWidth >= 768;
  const checks: [boolean, string][] = wide
    ? [
        controls
          ? [byItsControls(row, height, base), `${height} px, not ${base} or its controls' height`]
          : [wholeLines(height, base), `${height} px, not ${base} and whole 16 px lines`],
        [size === 13, `title ${style.fontSize}, not 13px`],
        [weight === titleWeight, `title weight ${weight}, not ${titleWeight}`],
      ]
    : [
        [height >= 43.5, `${height} px, under 44`],
        [size === 16, `title ${style.fontSize}, not 16px`],
      ];
  return checks.filter(([holds]) => !holds).map(([, said]) => `${name}: ${said}`);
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

/**
 * A row that holds controls (VS-1b) is its base height, or exactly its padding around its tallest
 * part, the rows of controls it wraps to: nothing beyond what it holds.
 */
function byItsControls(row: HTMLElement, height: number, base: number): boolean {
  const style = getComputedStyle(row);
  const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  const tallest = Math.max(
    0,
    ...[...row.children].map((child) => child.getBoundingClientRect().height),
  );
  return Math.abs(height - Math.max(base, padding + tallest)) <= 0.5;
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

/**
 * The two stories each list's file adds (VS-1, VS-2): its rows, the `Item`s in the list named
 * `list`, held to the standard at 1440 and at 390.
 */
export function rowStandardStories(
  list: string,
  shape: RowShape = {},
  /** What a row is in the list, where it is no `Item`: its `li`. */
  rows = '[data-slot="item"]',
) {
  const play = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const named = await within(canvasElement).findByRole("list", { name: list });
    await expectRows([...named.querySelectorAll<HTMLElement>(rows)], shape);
  };
  return {
    wide: { name: "Row standard, wide", globals: { viewport: { value: "wide" } }, play },
    phone: { name: "Row standard, phone", globals: { viewport: { value: "phone" } }, play },
  };
}
