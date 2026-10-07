import { useEffect, useState } from "react";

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
