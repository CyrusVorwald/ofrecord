import { useEffect, useState } from "react";

/** Whether a command still out has waited long enough, 300 ms, to show a spinner. */
export function usePendingIndicator(isPending: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!isPending) return;
    const timer = setTimeout(() => setLate(true), 300);
    return () => clearTimeout(timer);
  }, [isPending]);
  return isPending && late;
}
