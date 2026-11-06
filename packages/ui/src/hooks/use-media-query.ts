import * as React from "react";

/**
 * Tailwind's breakpoints as its stylesheet writes them, in rem with a range, so a query read in
 * script agrees with the classes at a fractional width (767.5 px is below `md`, which
 * `(max-width: 767px)` misses).
 */
export const belowMd = "(width < 48rem)";
export const md = "(width >= 48rem)";
export const lg = "(width >= 64rem)";
export const xl = "(width >= 80rem)";

/**
 * Whether `query` matches now, following the window as it changes, and `serverValue` where there
 * is no window (the server's render), through `useSyncExternalStore`, so it is right on the first
 * render in the browser.
 */
export function useMediaQuery(query: string, serverValue: boolean): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query],
  );
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}
