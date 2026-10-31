import { useSyncExternalStore } from "react";

/** Tailwind's breakpoints the app reads in script, so a width at the edge agrees with the stylesheet. */
const widths = {
  /** 1024 px: the process editor's panel sits over the editor beside its stack. */
  lg: "(width >= 64rem)",
  /** 1280 px: Inbox and My work show a row's decision beside the list; Insights its pane. */
  xl: "(width >= 80rem)",
} as const;

const subscribe = (query: string) => (onChange: () => void) => {
  const mql = window.matchMedia(query);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};
const subscribers = { lg: subscribe(widths.lg), xl: subscribe(widths.xl) };

/**
 * Whether the window is at least `at` wide, 1280 px unless told 1024 (`lg`): the one hook for it
 * (final review I10), as `useMedium` is for 768 px.
 */
export function useWide(at: keyof typeof widths = "xl") {
  return useSyncExternalStore(
    subscribers[at],
    () => window.matchMedia(widths[at]).matches,
    () => false,
  );
}
