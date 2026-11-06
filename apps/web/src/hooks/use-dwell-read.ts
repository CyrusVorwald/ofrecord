import { useEffect, useEffectEvent, useRef } from "react";
import { type InboxRow, newestOf } from "@/lib/inbox";

/** How long a row stays chosen before it is read, so keys pressed in a run read only where they stop. */
export const DWELL_MS = 300;
/**
 * Marks the row chosen read once it has stayed chosen `DWELL_MS`, as Linear's inbox does, through
 * the newest notice it shows. A row marked unread while it is chosen, by u here or on another
 * device, stays unread until it is chosen afresh or a newer notice comes: marking unread is the
 * reader's "come back to this", which a dwell must not undo, and no clock is compared, so neither
 * the server's time nor its answer's delay can. It sends once per row, newest notice, and unread
 * mark, so a server answering "still unread" never loops.
 */
export function useDwellRead(row: InboxRow | undefined, read: (rows: InboxRow[]) => void) {
  // The row as it is when the dwell ends, read outside the effect's keys.
  const mark = useEffectEvent(() => row && read([row]));
  const id = row?.id;
  const unread = row?.unread ?? false;
  const markedAt = row?.marked_unread_at;
  const newest = row ? newestOf(row) : undefined;
  const sent = useRef<string | undefined>(undefined);
  // The row's unread mark as it stood when it was chosen, or when its newest notice came.
  const chosen = useRef<{
    id: string | undefined;
    newest: string | undefined;
    markedAt: string | null | undefined;
  }>({ id: undefined, newest: undefined, markedAt: undefined });
  useEffect(() => {
    if (chosen.current.id !== id || chosen.current.newest !== newest)
      chosen.current = { id, newest, markedAt };
    if (id === undefined || !unread) return;
    if (markedAt && markedAt !== chosen.current.markedAt) return;
    const once = `${id} ${newest} ${markedAt ?? ""}`;
    if (sent.current === once) return;
    const timer = setTimeout(() => {
      sent.current = once;
      mark();
    }, DWELL_MS);
    return () => clearTimeout(timer);
  }, [id, unread, markedAt, newest]);
}
