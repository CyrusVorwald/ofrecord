// What a strip that scrolls sideways (tabs, views) knows of itself: which edges hide more, and how
// to bring an item into view within it, the strip alone and never the page (CMP-12).

/** Which edges of a horizontal scroller hide more content: what a fade on that edge says. */
export interface OverflowEdges {
  start: boolean;
  end: boolean;
}

/**
 * The edges of `el` that hide content, a pixel's rounding aside. In a right-to-left layout
 * `scrollLeft` runs from 0 down to negative, so its distance from the start is its size either way.
 */
export const overflowEdges = (el: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): OverflowEdges => {
  const from = Math.abs(el.scrollLeft);
  return { start: from > 1, end: from + el.clientWidth < el.scrollWidth - 1 };
};

/** How far from an edge an item stops, clear of the edge's fade. */
const FADE = 32;

/** Whether `item` shows whole inside the strip's own box, a pixel's rounding aside. */
export function wholeIn(strip: HTMLElement, item: HTMLElement): boolean {
  const room = strip.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  return box.left >= room.left - 0.5 && box.right <= room.right + 0.5;
}

/**
 * Scrolls a strip sideways, the least it takes, so `item` shows whole inside its padding and clear
 * of the edge fade (`justIn`: just inside, for an item a press chose): the strip alone, never the
 * page, and only when it overflows.
 */
export function itemInView(strip: HTMLElement, item: HTMLElement, justIn = false): void {
  if (strip.scrollWidth <= strip.clientWidth) return;
  // A pressed item is brought just inside, the least move, with no room for the fade.
  const CLEAR = justIn ? 0 : FADE;
  // By where the item and the strip are drawn, so the same sum scrolls a left-to-right strip and a
  // right-to-left one, whose `scrollLeft` counts down from 0.
  const left = strip.getBoundingClientRect().left;
  const right = left + strip.clientWidth;
  const box = item.getBoundingClientRect();
  if (box.left - CLEAR < left) strip.scrollLeft -= left - (box.left - CLEAR);
  else if (box.left + box.width + CLEAR > right)
    strip.scrollLeft += box.left + box.width + CLEAR - right;
}

/** The strip's chosen item: a selected tab, or the link or button marked current. */
export const CHOSEN =
  '[role="tab"][aria-selected="true"], [aria-current]:not([aria-current="false"])';
