import { belowMd } from "@ofrecord/ui/hooks/use-media-query";
import { useCallback, useEffect, useState } from "react";

/** The elements mounted under each name, newest last, whose height the name holds. */
const mounted = new Map<string, HTMLElement[]>();

/**
 * A ref whose element's height, and `gap`, while it is mounted, is the page's CSS variable `name`,
 * kept as the element grows and shrinks, so what must stay clear of a held bar reads its height
 * now. Several mounted at once (a dialog's over a page's), the newest holds the name, and the name
 * goes only with the last of them (review S5).
 */
export function useHeightAs<T extends HTMLElement>(name: `--${string}`, gap = 0) {
  const [element, setElement] = useState<T | null>(null);
  useEffect(() => {
    if (!element) return;
    const root = document.documentElement;
    const these = [...(mounted.get(name) ?? []), element];
    mounted.set(name, these);
    const measure = () => {
      const newest = mounted.get(name)?.at(-1);
      if (newest) root.style.setProperty(name, `${newest.offsetHeight + gap}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      const left = (mounted.get(name) ?? []).filter((e) => e !== element);
      mounted.set(name, left);
      if (left.length) measure();
      else root.style.removeProperty(name);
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
    const phone = window.matchMedia(belowMd);
    const clear = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || bar.contains(target) || !phone.matches) return;
      // With an on-screen keyboard up the browser scrolls the field into what is left in view
      // itself (iOS Safari, Chrome since 108), and the bar, held to the layout's foot, is behind
      // the keyboard: nothing to add, and a second scroll would compete with the browser's (S6).
      const view = window.visualViewport;
      if (view && view.height < window.innerHeight - 1) return;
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
