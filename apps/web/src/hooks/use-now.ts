import { useSyncExternalStore } from "react";
import { useReaderTime } from "./use-reader-time";

/**
 * The time to the minute, shared by every relative time on the page, so "5m" becomes "6m" while it
 * is read, as GitHub's relative-time element updates (each minute under an hour). One interval
 * serves every subscriber and stops when the last one leaves.
 */
const MINUTE = 60_000;
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    // The first to subscribe after a quiet spell reads the time afresh, not the last tick's.
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const l of listeners) l();
    }, MINUTE);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Now, as of the last whole minute the page ticked; a component reading it renders again each minute. */
export function useNow(): Date {
  // A time shown also draws again when the reader's format or zone changes (review N5).
  useReaderTime();
  const at = useSyncExternalStore(
    subscribe,
    () => now,
    () => now,
  );
  return new Date(at);
}
