import { useEffect, useRef, useState } from "react";

/** Whether `active` has held for `ms`; false again as soon as it stops. */
export function useAfter(ms: number, active = true): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!active) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms, active]);
  return active && late;
}

/** Whether a command still out has waited long enough, 300 ms, to show a spinner. */
export const usePendingIndicator = (isPending: boolean): boolean => useAfter(300, isPending);

/**
 * Whether a part's loader shows (interaction standard ST-5, Linear's anti-flicker loader): only
 * once `active` has held for 350 ms, and then for at least 500 ms, so a quick read shows nothing
 * and a slow one never flashes.
 */
export function useLoaderShown(active: boolean): boolean {
  const late = useAfter(350, active);
  const [held, setHeld] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (late) {
      if (!held) since.current = Date.now();
      setHeld(true);
      return;
    }
    // Busy again within the hold, it stays shown until this read ends, never hides to come back.
    if (!held || active) return;
    const timer = setTimeout(() => setHeld(false), Math.max(0, 500 - (Date.now() - since.current)));
    return () => clearTimeout(timer);
  }, [late, held, active]);
  return late || held;
}

/**
 * What a part shows once its read answers, held back while its placeholder must stay (interaction
 * standard ST-5): a read that answers within 350 ms shows its data at once, with no placeholder
 * seen; a slower one keeps the placeholder for at least 500 ms from when it showed, however soon the
 * data lands after, so it never flashes. Undefined while the part should show `Pending`.
 */
export function useHeld<T>(data: T | undefined): T | undefined {
  const shown = useLoaderShown(data === undefined);
  return shown ? undefined : data;
}
