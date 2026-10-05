import type { HistoryEntryPublic } from "@ofrecord/schemas";
import { threads } from "@ofrecord/schemas/comment-text";
import type { Comment } from "./tables";

/**
 * The History feed's one story (docs/client-architecture.md, Comments): entries and comment threads
 * by the server's instants, an entry first on a tie. A thread later than the last entry read waits
 * for the history's end unless it is `revealed`, as a linked comment is.
 */
export type TimelineItem =
  | { kind: "entry"; entry: HistoryEntryPublic }
  | { kind: "comment"; comment: Comment; replies: Comment[] };

export function timeline(
  entries: readonly HistoryEntryPublic[],
  comments: readonly Comment[],
  historyDone: boolean,
  revealed?: string,
): TimelineItem[] {
  const at = (instant: string) => Date.parse(instant);
  const last = entries.at(-1);
  const shown = threads(comments).filter(
    ({ comment: c }) =>
      historyDone ||
      c.id === revealed ||
      (last !== undefined && at(c.created_at) <= at(last.occurred_at)),
  );
  const items: TimelineItem[] = [];
  let next = 0;
  const threadsBefore = (instant: number) => {
    for (; next < shown.length; next++) {
      const t = shown[next] as (typeof shown)[number];
      if (at(t.comment.created_at) >= instant) return;
      items.push({ kind: "comment", ...t });
    }
  };
  for (const entry of entries) {
    threadsBefore(at(entry.occurred_at));
    items.push({ kind: "entry", entry });
  }
  threadsBefore(Number.POSITIVE_INFINITY);
  return items;
}
