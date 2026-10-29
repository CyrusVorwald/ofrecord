import { useCallback, useEffect, useState } from "react";

/**
 * A ref whose element's height, and `gap`, while it is mounted, is the page's CSS variable `name`, kept as
 * the element grows and shrinks, so what must stay clear of a held bar reads its height now.
 */
export function useHeightAs<T extends HTMLElement>(name: `--${string}`, gap = 0) {
  const [element, setElement] = useState<T | null>(null);
  useEffect(() => {
    if (!element) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty(name, `${element.offsetHeight + gap}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty(name);
    };
  }, [element, name, gap]);
  return setElement;
}

/**
 * A ref for a bar held at the foot of a phone's screen (`data-sticky-bar`): its height and 8 px
 * more are `--sticky-bar`, which the document's bottom scroll padding reads (`__root.tsx`), so
 * focus and scrolling into view stop above the whole bar, however many lines it holds now (WCAG
 * 2.2, 2.4.11; interaction standard PH-2). Chrome's focus scrolls only what is wholly out of view,
 * so a field the bar covers in part is brought above it as it takes focus.
 */
export function useStickyBar<T extends HTMLElement>() {
  const setHeight = useHeightAs<T>("--sticky-bar", 8);
  const [bar, setBar] = useState<T | null>(null);
  useEffect(() => {
    if (!bar) return;
    // The scroll padding that stops it above the bar is a phone's (`__root.tsx`).
    const phone = window.matchMedia("(max-width: 767px)");
    const clear = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || bar.contains(target) || !phone.matches) return;
      const box = target.getBoundingClientRect();
      const edge = bar.getBoundingClientRect();
      if (box.bottom > edge.top && box.top < edge.bottom)
        target.scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("focusin", clear);
    return () => document.removeEventListener("focusin", clear);
  }, [bar]);
  return useCallback(
    (element: T | null) => {
      setHeight(element);
      setBar(element);
    },
    [setHeight],
  );
}
