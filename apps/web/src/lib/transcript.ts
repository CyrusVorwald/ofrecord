/** The parts of a transcript line the drawer groups and finds by. */
export interface LineFacts {
  mine: boolean;
  speaker: string | null;
  source: string | null;
  text: string;
  gap?: boolean;
  live?: boolean;
}

/**
 * Whether each line continues the one before it: the same speaker on the same side, heard the same
 * way, so the drawer shows the speaker once over their run of lines, as Granola groups a speaker's
 * consecutive lines. A gap, a live line, or a new speaker starts a run. Pure.
 */
export function continuesRun(lines: readonly LineFacts[]): boolean[] {
  return lines.map((line, i) => {
    const before = i > 0 ? lines[i - 1] : undefined;
    return (
      before !== undefined &&
      !line.gap &&
      !before.gap &&
      !line.live &&
      !before.live &&
      line.speaker !== null &&
      line.mine === before.mine &&
      line.speaker === before.speaker &&
      line.source === before.source
    );
  });
}

/** The lines whose text holds the words, in order, by index, any case; none for no words. Pure. */
export function matchesOf(lines: readonly LineFacts[], words: string): number[] {
  const needle = words.trim().toLowerCase();
  if (!needle) return [];
  return lines.flatMap((l, i) => (!l.gap && l.text.toLowerCase().includes(needle) ? [i] : []));
}

/** The match to step to from `at` by `by` (+1 or -1), wrapping round, as a browser's find does. */
export const stepMatch = (count: number, at: number, by: 1 | -1): number =>
  count === 0 ? 0 : (((at + by) % count) + count) % count;
