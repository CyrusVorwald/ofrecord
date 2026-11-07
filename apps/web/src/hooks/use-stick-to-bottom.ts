import { type RefObject, useEffect } from "react";

/** Within this many pixels of the end, the reader is at the end. */
const AT_END_PX = 16;
/** What the reader does that may take them away from the end: they have taken over. */
const READER_MOVES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
/** What the reader does that may bring them back to it. */
const READER_RETURNS = ["scroll", "touchend", "pointerup"] as const;

/** Whether a move of the reader's leaves the end: up by the wheel or a key, or a touch or press. */
function leaves(event: Event): boolean {
  if (event instanceof WheelEvent) return event.deltaY < 0;
  if (event instanceof KeyboardEvent) return ["ArrowUp", "PageUp", "Home"].includes(event.key);
  return true;
}

/**
 * Follows the end of `content` inside `scroller` as it grows, while the reader is at the end, as
 * Claude's conversation follows an answer being written: from the first content, and on each
 * change of its size, wherever the change comes from. The reader's own move up, by the wheel, a
 * key, a touch or a press, stops it, and coming back to the end starts it again. A change of layout
 * alone never stops it, so a stored answer that replaces a longer streamed one is still followed.
 * It sets `scrollTop`, so nothing animates.
 */
export function useStickToBottom(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const box = scroller.current;
    const list = content.current;
    if (!box || !list) return;
    let following = true;
    const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight <= AT_END_PX;
    const toEnd = () => {
      if (following) box.scrollTop = box.scrollHeight;
    };
    const leave = (event: Event) => {
      if (leaves(event)) following = false;
    };
    const rejoin = () => {
      if (atEnd()) following = true;
    };
    toEnd();
    const observer = new ResizeObserver(toEnd);
    observer.observe(list);
    for (const type of READER_MOVES) box.addEventListener(type, leave, { passive: true });
    for (const type of READER_RETURNS) box.addEventListener(type, rejoin, { passive: true });
    return () => {
      observer.disconnect();
      for (const type of READER_MOVES) box.removeEventListener(type, leave);
      for (const type of READER_RETURNS) box.removeEventListener(type, rejoin);
    };
  }, [scroller, content]);
}
