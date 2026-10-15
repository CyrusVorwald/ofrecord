import { useSyncExternalStore } from "react";

/** Tailwind's `md`, so the pane and the sheet agree with the stylesheet at 767 and 768 px. */
const MEDIUM_QUERY = "(width >= 48rem)";

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(MEDIUM_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

const getSnapshot = () => window.matchMedia(MEDIUM_QUERY).matches;
const getServerSnapshot = () => true;

/** Whether the window is 768 px wide or more, where the assistant is a pane beside the page. */
export function useMedium() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
