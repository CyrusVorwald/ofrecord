import { useEffect, useEffectEvent, useRef } from "react";
import { type InboxRow, newestOf } from "@/lib/inbox";

/** How long a row stays chosen before it is read, so keys pressed in a run read only where they stop. */
export const DWELL_MS = 300;
/** How long after u the dwell leaves a row unread, as Linear's guard. */
const UNREAD_GUARD_MS = 500;

/**
 * Marks the row chosen read once it has stayed chosen `DWELL_MS`, as Linear's inbox does, through
 * the newest notice it shows; not within `UNREAD_GUARD_MS` of the reader marking it unread. It sends
 * once per row, newest notice, and unread mark, so a server answering "still unread" never loops.
 */
export function useDwellRead(row: InboxRow | undefined, read: (rows: InboxRow[]) => void) {
  const mark = useEffectEvent((target: InboxRow) => read([target]));
  const id = row?.id;
  const unread = row?.unread ?? false;
  const markedAt = row?.marked_unread_at;
  const newest = row ? newestOf(row) : undefined;
  const sent = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!row || !unread) return;
    if (markedAt && Date.now() - Date.parse(markedAt) < UNREAD_GUARD_MS) return;
    const once = `${id} ${newest} ${markedAt ?? ""}`;
    if (sent.current === once) return;
    const timer = setTimeout(() => {
      sent.current = once;
      mark(row);
    }, DWELL_MS);
    return () => clearTimeout(timer);
  }, [id, unread, markedAt, newest]);
}
