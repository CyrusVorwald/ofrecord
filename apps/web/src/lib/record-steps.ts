import type { Input } from "./api";

// A record opened from its object's list keeps that list, as Attio's record reads "3 of 7 in All
// requests" with up and down (wave 7, OR-8). The list rides in the record's history entry, not its
// address, so the address stays the record's own: a link, a new tab, or a direct visit has no list,
// and the page then shows none.

/** The list a record was opened from: the read that listed it, and what the page calls it. */
export interface RecordListPlace {
  input: Input<"list-records">;
  /** The View shown, else the object's plural name: "Parties", "Vendors to renew". */
  name: string;
  /**
   * Where the record stood when it was opened or stepped to, from 0, so a reload reads the pages
   * up to it before it can be found (review S6).
   */
  index?: number;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    recordList?: RecordListPlace;
  }
}

/** Where a record stands among the rows read so far, and the rows either side; none when absent. */
export interface RecordStep {
  /** Its place, from 1. */
  position: number;
  /** How many the list holds, the server's count, or the rows read when it gave none. */
  total: number;
  previous: string | undefined;
  /** The next row read; undefined past the last read, though more may follow (`more`). */
  next: string | undefined;
  /** Whether rows follow the last one read, so Next reads the next page first. */
  more: boolean;
}

/** `id`'s step among `ids`, the rows read so far in order, of `total` in all. */
export function stepOf(
  ids: readonly string[],
  id: string,
  total: number | null | undefined,
): RecordStep | undefined {
  const index = ids.indexOf(id);
  if (index < 0) return undefined;
  const count = Math.max(total ?? ids.length, ids.length);
  return {
    position: index + 1,
    total: count,
    previous: ids[index - 1],
    next: ids[index + 1],
    more: index + 1 < count && ids[index + 1] === undefined,
  };
}

/** Whether the list must read another page before `index`, the record's place, can be among the rows. */
export const readsOnTo = (read: number, index: number | undefined, hasMore: boolean): boolean =>
  index !== undefined && index >= read && hasMore;
