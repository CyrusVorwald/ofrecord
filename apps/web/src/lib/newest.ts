import { useState } from "react";

/**
 * Answers applied in the order their requests were sent (docs/client-architecture.md, Checks (A)):
 * `next()` numbers a request, and `apply(n)` says whether its answer or failure is as new as the
 * last applied, and marks it applied, so an older answer never replaces a newer one. The same
 * object every render, so an effect may name it among what it depends on.
 */
export function useNewest() {
  const [newest] = useState(() => {
    const at = { sent: 0, applied: 0 };
    return {
      next: () => ++at.sent,
      apply: (n: number) => {
        if (n < at.applied) return false;
        at.applied = n;
        return true;
      },
    };
  });
  return newest;
}
