import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useRested } from "@/hooks/use-rested";
import { SEARCH_MS } from "@/lib/case-list";
import { type RecordRow, recordChoices } from "@/lib/tables";

const noRecords: RecordRow[] = [];

/** What a record's list says beside its records, or in their place, as the read stands. */
function said(read: {
  waiting: boolean;
  paused: boolean;
  typed: boolean;
  loaded: boolean;
  q: string;
  shown: number;
  more: boolean;
}): string | undefined {
  if (read.waiting)
    return read.paused ? "Waiting for a connection" : read.typed ? "Searching" : "Loading records";
  // A read that failed says why below.
  if (!read.loaded) return undefined;
  if (read.shown === 0) return read.q ? "No record matches." : "No records yet.";
  if (read.more)
    return read.q
      ? "More records match than are shown. Type more of the name."
      : "Not every record is shown. Type a name to find one.";
  return undefined;
}

/**
 * The first page of an object's records that match `typed`, read once the keys rest and while
 * `open`, as `RecordChoice` and a filter's value list find them (`list-records` with `q`). While
 * the next search is read the last one's records stay, so a list does not collapse and regrow on
 * each pause, as Linear's and Attio's pickers keep theirs. With no object there are no records.
 */
export function useRecordSearch(objectId: string | undefined, typed: string, open: boolean) {
  const q = useRested(typed.trim(), SEARCH_MS);
  const found = useInfiniteQuery({
    ...recordChoices(objectId ?? "", q),
    enabled: open && objectId !== undefined,
    placeholderData: keepPreviousData,
  });
  const waiting =
    objectId !== undefined && (found.isPending || found.isPlaceholderData || typed.trim() !== q);
  const page = found.data?.pages[0];
  return {
    q,
    waiting,
    paused: found.isPaused,
    /** Whether a read has answered, or there is nothing to read. */
    loaded: objectId === undefined || page !== undefined,
    records: objectId === undefined ? noRecords : (page?.items ?? noRecords),
    error: found.isError ? found.error : undefined,
    /** What to say, given how many of these the list shows; `more` if it may say some are not. */
    saying: (shown: number, more = true) =>
      said({
        waiting,
        paused: found.isPaused,
        typed: typed.trim() !== "",
        loaded: objectId === undefined || page !== undefined,
        q,
        shown,
        more: more && !!page?.next_cursor,
      }),
  };
}
