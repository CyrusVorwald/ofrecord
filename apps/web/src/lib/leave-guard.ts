import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { waitingIn } from "./online";
import { outboxBusy, outboxWouldLose, subscribeOutboxBusy } from "./outbox";
import { anyHeld } from "./writes";

// The waiting changes live in this tab's memory alone (DECISIONS.md, offline reads), so leaving the
// page loses them; the browser asks before it does, as Linear's would lose nothing it had kept.

/**
 * Whether leaving now would lose changes: a write paused for the connection; offline, a write held
 * under its toast; or what the outbox holds that the page unloading could not send (offline,
 * anything; online, a page too large for the unload's budget, or a page's newer text behind a save
 * whose answer never came, `outboxWouldLose`).
 */
export const wouldLose = (queryClient: QueryClient): boolean =>
  waitingIn(queryClient) > 0 || (!onlineManager.isOnline() && anyHeld()) || outboxWouldLose();

/**
 * Asks before the page unloads while `armed`, or the outbox holds something typed, and something
 * would be lost. Listened for only then, since a `beforeunload` listener can keep the browser from
 * caching the page; what would be lost is weighed only as it unloads.
 */
export function useLeaveGuard(queryClient: QueryClient, armed: boolean): void {
  const typing = useSyncExternalStore(subscribeOutboxBusy, outboxBusy, () => false);
  const listening = armed || typing;
  useEffect(() => {
    if (!listening) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!wouldLose(queryClient)) return;
      event.preventDefault();
      // Older browsers ask only when a value is set.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queryClient, listening]);
}
