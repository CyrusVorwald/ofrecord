import { useState } from "react";
import { sameValue } from "./same-value";

/**
 * `value` while `pending` is false; while it is true, the value it had when it last was not, as a
 * list read again keeps showing the rows it had, and so the display they were read with (RL-3).
 * Values are compared by what they hold (`sameValue`), since a display is made anew each render.
 */
export function useSettled<T>(value: T, pending: boolean): T {
  const [held, setHeld] = useState(value);
  // Set while rendering, as React's "adjust state when a prop changes", so no frame shows the gap.
  if (!pending && !sameValue(held, value)) setHeld(value);
  return pending ? held : value;
}
