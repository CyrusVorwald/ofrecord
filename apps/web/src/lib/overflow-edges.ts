import { type RefObject, useEffect, useState } from "react";

/** Which edges of a horizontal scroller hide more content: what a fade on that edge says. */
export interface OverflowEdges {
  start: boolean;
  end: boolean;
}

/** The edges of `el` that hide content, a pixel's rounding aside. */
export const overflowEdges = (el: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): OverflowEdges => ({
  start: el.scrollLeft > 1,
  end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
});

/**
 * The edges of the scroller `ref` holds that hide content, kept as it scrolls or resizes, so a strip
 * of tabs can fade the edge with more past it (CP-8), as a phone's tab strips do.
 */
export function useOverflowEdges(ref: RefObject<HTMLElement | null>): OverflowEdges {
  const [edges, setEdges] = useState<OverflowEdges>({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setEdges((was) => {
        const now = overflowEdges(el);
        return now.start === was.start && now.end === was.end ? was : now;
      });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      resized.disconnect();
    };
  }, [ref]);
  return edges;
}

/**
 * Scrolls a strip sideways, the least it takes, so `tab` shows whole inside its padding and clear of
 * the edge fade: the strip alone, never the page, and only when it overflows (review N2, N7).
 */
export function tabInView(strip: HTMLElement, tab: HTMLElement): void {
  if (strip.scrollWidth <= strip.clientWidth) return;
  const pad = 32;
  const left =
    tab.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
  const right = left + tab.getBoundingClientRect().width;
  if (left - pad < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - pad);
  else if (right + pad > strip.scrollLeft + strip.clientWidth)
    strip.scrollLeft = right + pad - strip.clientWidth;
}

/** Scrolls a strip's selected tab into view, as a phone's tab strips keep it. */
export function selectedTabInView(strip: HTMLElement | null): void {
  const tab = strip?.querySelector<HTMLElement>(`[role="tab"][aria-selected="true"]`);
  if (strip && tab) tabInView(strip, tab);
}

/** The strip `ref` holds, its selected tab scrolled into view as it first shows. */
export function useSelectedInView(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    selectedTabInView(ref.current);
  }, [ref]);
}
