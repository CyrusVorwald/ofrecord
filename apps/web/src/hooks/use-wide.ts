import { useSyncExternalStore } from "react";

/** Tailwind's `xl`, so a width between 1279 and 1280 px agrees with the stylesheet. */
const WIDE_QUERY = "(width >= 80rem)";

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(WIDE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

const getSnapshot = () => window.matchMedia(WIDE_QUERY).matches;
const getServerSnapshot = () => false;

/** Whether the window is 1280 px wide or more, where My work shows a row's decision beside the list. */
export function useWide() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
