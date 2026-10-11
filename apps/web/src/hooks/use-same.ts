import { useRef } from "react";

/**
 * `value`, or the one before it while the two are equal as JSON, so a read keyed by it, or a memo
 * that depends on it, does not run again for a copy made on each render.
 */
export function useSame<T>(value: T): T {
  const held = useRef(value);
  if (JSON.stringify(held.current) !== JSON.stringify(value)) held.current = value;
  return held.current;
}
