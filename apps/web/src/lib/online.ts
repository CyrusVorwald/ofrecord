import { onlineManager } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

// Whether the server can be reached is probed, not trusted, as Linear probes (DECISIONS.md, the
// connection probe): `navigator.onLine` is true behind a captive portal or a dead link, so while the
// event stream is down a HEAD to /healthz every PROBE_MS tells TanStack Query's `onlineManager`, and
// every control that needs a connection disables until a probe or the stream answers.

/** How often the server is asked for while the event stream is down. */
export const PROBE_MS = 500;

/** Probes the server every PROBE_MS until stopped, telling `onlineManager` each answer. */
export function probeConnection(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const probe = async () => {
    const reached = await fetch("/healthz", { method: "HEAD", cache: "no-store" }).then(
      () => true,
      () => false,
    );
    if (stopped) return;
    onlineManager.setOnline(reached);
    timer = setTimeout(probe, PROBE_MS);
  };
  void probe();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export const useOnline = (): boolean =>
  useSyncExternalStore(
    onlineManager.subscribe,
    () => onlineManager.isOnline(),
    () => true,
  );
