// A line diff of two texts, as GitHub's file view shows a change between revisions (wave 7,
// AU-9, AUT-X3): the lines both keep, those only the earlier had, and those only the later has, in
// order. The longest common run of lines is kept, so a moved paragraph reads as removed and added.

/** One line of a diff: kept in both, only in the earlier text, or only in the later. */
export interface DiffLine {
  kind: "same" | "removed" | "added";
  text: string;
}

/** Past this many lines on both sides, the diff is each side whole, too long to align by line. */
const ALIGNED_MAX = 2000;

/** How many lines `a` from `i` and `b` from `j` have in common, for every `i` and `j`. */
function commonTails(a: string[], b: string[]): number[][] {
  const common = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  const at = (x: number, y: number) => (common[x] as number[])[y] as number;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (common[i] as number[])[j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  return common;
}

/** A text's lines; an empty text has none. */
const linesOf = (text: string) => (text === "" ? [] : text.split("\n"));

/**
 * The lines of `before` and `after`, matched by the longest common subsequence. The lines both
 * start and end with are kept as they are first, so an edit of a few lines in a long text aligns
 * only what lies between them (authoring review S5).
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const same = (lines: string[]) => lines.map((text) => ({ kind: "same" as const, text }));
  return [
    ...same(a.slice(0, head)),
    ...alignedDiff(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...same(a.slice(a.length - tail)),
  ];
}

/** The lines of `a` and `b`, aligned by the longest common subsequence, unless too long to. */
function alignedDiff(a: string[], b: string[]): DiffLine[] {
  if (a.length * b.length > ALIGNED_MAX * ALIGNED_MAX)
    return [
      ...a.map((text) => ({ kind: "removed" as const, text })),
      ...b.map((text) => ({ kind: "added" as const, text })),
    ];
  const common = commonTails(a, b);
  const at = (x: number, y: number) => (common[x] as number[])[y] as number;
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const kept = i < a.length && j < b.length && a[i] === b[j];
    // A replaced line reads removed, then added, as GitHub shows it.
    const gone = !kept && i < a.length && (j === b.length || at(i + 1, j) >= at(i, j + 1));
    if (kept) lines.push({ kind: "same", text: a[i] as string });
    else if (gone) lines.push({ kind: "removed", text: a[i] as string });
    else lines.push({ kind: "added", text: b[j] as string });
    if (kept || gone) i++;
    if (!gone) j++;
  }
  return lines;
}

/** How many lines a diff adds and removes, as its summary says: "2 lines added, 1 removed". */
export function diffCounts(lines: readonly DiffLine[]) {
  return {
    added: lines.filter((l) => l.kind === "added").length,
    removed: lines.filter((l) => l.kind === "removed").length,
  };
}
