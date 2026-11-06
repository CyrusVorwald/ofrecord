import { useRef } from "react";
import { sameValue } from "@/lib/same-value";

/**
 * `value`, or the one before it while the two hold the same (`sameValue`), so a read keyed by it, or a memo
 * that depends on it, does not run again for a copy made on each render.
 */
export function useSame<T>(value: T): T {
  const held = useRef(value);
  if (!sameValue(held.current, value)) held.current = value;
  return held.current;
}
