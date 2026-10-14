import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { waitingIn } from "./online";
import { unsentWaiting } from "./unsent";
import { anyHeld } from "./writes";

// The waiting changes live in this tab's memory alone (DECISIONS.md, offline reads), so leaving the
// page loses them; the browser asks before it does, as Linear's would lose nothing it had kept.

/**
 * Whether leaving now would lose changes: a write paused for the connection, or, offline, a write
 * held under its toast or unsent words, which the page unloading could not send.
 */
export const wouldLose = (queryClient: QueryClient): boolean =>
  waitingIn(queryClient) > 0 || (!onlineManager.isOnline() && (anyHeld() || unsentWaiting()));

/**
 * Asks before the page unloads while `armed` and something would be lost. Listened for only while
 * armed, since a `beforeunload` listener can keep the browser from caching the page.
 */
export function useLeaveGuard(queryClient: QueryClient, armed: boolean): void {
  useEffect(() => {
    if (!armed) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!wouldLose(queryClient)) return;
      event.preventDefault();
      // Older browsers ask only when a value is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queryClient, armed]);
}
