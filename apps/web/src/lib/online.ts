import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

// Whether the app can reach its server, as Linear checks it (docs/client-architecture.md, Write
// paths): the browser's `offline` is believed at once, since it is never wrong when it says so; its
// `online` is not, since it stays true on a captive portal or a dead VPN. While in doubt, after the
// browser's `online`, the event stream dropping, or a request that never reached the server, the app
// asks its server's `/healthz` every 500 ms (Linear asks `/?connectivity-probe=` as often) and is
// online only once one answers as the server does.

/** How often the server is asked while in doubt, Linear's interval. */
export const PROBE_MS = 500;
/** How long one probe may take before it counts as unanswered. */
const PROBE_TIMEOUT_MS = 5_000;

/** Whether `/healthz` answered as OfRecord's server does, not as a portal's page would. */
export async function probe(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher("/healthz", {
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

let doubt: (() => void) | undefined;

/**
 * The connection may be gone: the app asks its server until it answers. Nothing happens until the
 * app has started watching (`watchConnectivity`), so a test that fails a request probes nothing.
 */
export const doubtConnection = () => doubt?.();

/**
 * Watches the connection for the app, in place of TanStack Query's own listener on the browser's
 * events, and feeds its `onlineManager`, which pauses and resumes reads and writes by it. Returns
 * what stops watching.
 */
export function watchConnectivity(fetcher: typeof fetch = (...args) => fetch(...args)) {
  onlineManager.setEventListener((setOnline) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let probing = false;
    const check = async () => {
      const answered = await probe(fetcher);
      setOnline(answered);
      if (answered) probing = false;
      else timer = setTimeout(() => void check(), PROBE_MS);
    };
    const inDoubt = () => {
      if (probing) return;
      probing = true;
      void check();
    };
    const offline = () => {
      setOnline(false);
      inDoubt();
    };
    doubt = inDoubt;
    window.addEventListener("offline", offline);
    window.addEventListener("online", inDoubt);
    if (!navigator.onLine) offline();
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", inDoubt);
      clearTimeout(timer);
      doubt = undefined;
    };
  });
  // Stops watching: the listener set in its place takes nothing.
  return () => onlineManager.setEventListener(() => undefined);
}

// TanStack Query starts online until an `offline` event; navigator.onLine is false only when the
// device is certainly offline, so a page that loads offline says so at once.
export const useOnline = (): boolean =>
  useSyncExternalStore(
    onlineManager.subscribe,
    () => onlineManager.isOnline() && navigator.onLine,
    () => true,
  );

/** The paused writes, waiting for a connection, of `queryClient`. */
const waitingIn = (queryClient: QueryClient) =>
  queryClient
    .getMutationCache()
    .getAll()
    .filter((m) => m.state.isPaused).length;

/** How many writes wait for a connection to be sent, as the offline notice counts them (Linear). */
export const useWaitingWrites = (queryClient: QueryClient): number =>
  useSyncExternalStore(
    (listener) => queryClient.getMutationCache().subscribe(listener),
    () => waitingIn(queryClient),
    () => 0,
  );
