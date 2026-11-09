import { useState } from "react";
import { sameValue } from "@/lib/same-value";

/**
 * `value`, or the one before it while the two hold the same (`sameValue`), so a read keyed by it, or a memo
 * that depends on it, does not run again for a copy made on each render.
 */
export function useSame<T>(value: T): T {
  const [held, setHeld] = useState(value);
  if (sameValue(held, value)) return held;
  setHeld(value);
  return value;
}
