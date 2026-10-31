import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import {
  CHOSEN,
  itemInView,
  type OverflowEdges,
  overflowEdges,
} from "@ofrecord/ui/lib/scroll-strip";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";

/** How long after a press in the strip what it chose is taken as the press's, not the address's. */
const PRESS_MS = 1000;

/**
 * A row of tabs or views that scrolls sideways within itself when it is wider than its place, as a
 * phone's tab strips do (GitHub's at 390 px): an edge that hides more fades (`data-more-before`,
 * `data-more-after`, drawn in globals.css), the chosen item is scrolled into view as the strip shows
 * and whenever another is chosen, and an item reached by the keys shows whole, clear of the fade
 * (the `edge-fade-start` and `edge-fade-end` utilities, which know a right-to-left layout).
 * The strip scrolls, never the page; it keeps its own edges, with no negative margin. A pointer's
 * press never scrolls it under the pointer (interaction standard ST-1): an item chosen by a press
 * in the strip, or focused by one, stays where it was pressed.
 */
function ScrollStrip({ render, className, ...props }: useRender.ComponentProps<"div">) {
  const ref = useRef<HTMLElement>(null);
  // When a pointer last pressed inside the strip: what it chose in that moment stays put.
  const pressed = useRef(Number.NEGATIVE_INFINITY);
  const [edges, setEdges] = useState<OverflowEdges>({ start: false, end: false });
  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const measure = () =>
      setEdges((was) => {
        const now = overflowEdges(strip);
        return now.start === was.start && now.end === was.end ? was : now;
      });
    const chosenInView = () => {
      const chosen = strip.querySelector<HTMLElement>(CHOSEN);
      if (chosen && performance.now() - pressed.current > PRESS_MS) itemInView(strip, chosen);
      measure();
    };
    chosenInView();
    strip.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    resized.observe(strip);
    // Another item chosen, by a press or by the address, comes into view; items that arrive after
    // the strip shows (record views read late) are measured as they come.
    const chosen = new MutationObserver(chosenInView);
    chosen.observe(strip, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected", "aria-current"],
    });
    return () => {
      strip.removeEventListener("scroll", measure);
      resized.disconnect();
      chosen.disconnect();
    };
  }, []);
  return useRender({
    defaultTagName: "div",
    render,
    ref,
    props: mergeProps<"div">(
      {
        className: cn(
          "flex min-w-0 scroll-px-4 overflow-x-auto data-more-after:edge-fade-end data-more-before:edge-fade-start",
          className,
        ),
        onPointerDown: () => {
          pressed.current = performance.now();
        },
        onFocus: (event) => {
          // Reached by the keyboard, an item comes into view; a pointer's focus leaves it be.
          if (
            ref.current &&
            event.target instanceof HTMLElement &&
            event.target !== ref.current &&
            event.target.matches(":focus-visible")
          )
            itemInView(ref.current, event.target);
        },
      },
      {
        "data-slot": "scroll-strip",
        "data-more-before": edges.start || undefined,
        "data-more-after": edges.end || undefined,
      } as Record<string, unknown>,
      props,
    ),
  });
}

export { ScrollStrip };
