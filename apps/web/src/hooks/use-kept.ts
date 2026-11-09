import { useState } from "react";
import { sameValue } from "@/lib/same-value";

/**
 * `value` while `keep` holds, and the last such value once it does not, held in state as React
 * keeps information from earlier renders: what a closing dialog asked stays drawn while it closes,
 * and the last step found stays while the list no longer holds it. Never a ref read while rendering.
 */
export function useKept<T>(value: T, keep: boolean): T {
  const [held, setHeld] = useState(value);
  // Compared by value, so a copy made on each render is not stored again and again.
  if (keep && !sameValue(held, value)) setHeld(value);
  return keep ? value : held;
}
