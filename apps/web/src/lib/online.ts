import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

// Whether the app can reach its server, as Linear checks it (docs/client-architecture.md, Write
// paths): the browser's `offline` is believed at once, since it is never wrong when it says so; its
// `online` is not, since it stays true on a captive portal or a dead VPN. While in doubt, after the
// browser's `online`, the event stream dropping, or a request that never reached the server, the app
// asks its server's `/healthz` (Linear asks `/?connectivity-probe=`) and is online only once one
// answers as the server does. It asks first after 500 ms, Linear's interval, then twice as long each
// time up to 15 s, so a long outage costs a request every 15 s rather than two a second, and every
// tab does not ask a server that is down at once when it recovers. A hidden tab asks nothing until it
// is shown or focused, and while the browser itself says it is offline the app waits for its
// `online` rather than asking.

/** How long after the first unanswered question the server is asked again, Linear's interval. */
export const PROBE_MS = 500;
/** The longest wait between questions during an outage. */
export const PROBE_MAX_MS = 15_000;

/** The wait before the next question, after `asked` unanswered ones: 0.5 s, 1, 2, 4, up to 15 s. */
export const probeDelay = (asked: number): number =>
  Math.min(PROBE_MAX_MS, PROBE_MS * 2 ** Math.max(0, asked - 1));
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
    let asking = false;
    let asked = 0;
    const later = () => {
      // A hidden tab, or a browser that says it is offline, waits to be shown or for its `online`.
      if (document.hidden || !navigator.onLine) return;
      // A tenth either way, so tabs that lost the server together do not ask it together.
      timer = setTimeout(
        () => {
          timer = undefined;
          if (!document.hidden) askNow();
        },
        probeDelay(asked) * (0.9 + Math.random() * 0.2),
      );
    };
    async function check() {
      asking = true;
      const answered = await probe(fetcher);
      asking = false;
      if (!probing) return;
      asked += 1;
      setOnline(answered);
      if (answered) probing = false;
      else later();
    }
    function askNow() {
      if (!probing || asking) return;
      clearTimeout(timer);
      timer = undefined;
      void check();
    }
    const inDoubt = () => {
      if (probing) return;
      probing = true;
      asked = 0;
      askNow();
    };
    const offline = () => {
      setOnline(false);
      inDoubt();
    };
    // The browser's `online`, or the tab shown or focused again, asks at once while in doubt.
    const back = () => (probing ? askNow() : inDoubt());
    const shown = () => {
      if (!document.hidden) askNow();
    };
    doubt = inDoubt;
    window.addEventListener("offline", offline);
    window.addEventListener("online", back);
    window.addEventListener("focus", askNow);
    document.addEventListener("visibilitychange", shown);
    if (!navigator.onLine) offline();
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", back);
      window.removeEventListener("focus", askNow);
      document.removeEventListener("visibilitychange", shown);
      clearTimeout(timer);
      probing = false;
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
export const waitingIn = (queryClient: QueryClient) =>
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
