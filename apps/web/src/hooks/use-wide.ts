import { useSyncExternalStore } from "react";

const wide = "(min-width: 1280px)";

/** Whether the screen is 1280 px or wider, where a requirement opens beside the list. */
export function useWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(wide);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(wide).matches,
    () => true,
  );
}
