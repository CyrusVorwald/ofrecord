import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import {
  CHOSEN,
  itemInView,
  type OverflowEdges,
  overflowEdges,
  wholeIn,
} from "@ofrecord/ui/lib/scroll-strip";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";

/**
 * A row of tabs or views that scrolls sideways within itself when it is wider than its place, as a
 * phone's tab strips do (GitHub's at 390 px): an edge that hides more fades (`data-more-before`,
 * `data-more-after`, drawn in globals.css), the chosen item is scrolled into view as the strip shows
 * and whenever another is chosen, and an item reached by the keys shows whole, clear of the fade
 * (the `edge-fade-start` and `edge-fade-end` utilities, which know a right-to-left layout).
 * The strip scrolls, never the page; it keeps its own edges, with no negative margin. A pointer's
 * press never scrolls it under the pointer (interaction standard ST-1): the item a press chose
 * stays where it was pressed if it shows whole, and one half hidden is brought just into view, as
 * GitHub's tabs are; the address choosing it, or the keys reaching it, bring it clear of the fade.
 * A press's hold ends as its choice settles or another press lands elsewhere.
 */
function ScrollStrip({ render, className, ...props }: useRender.ComponentProps<"div">) {
  const ref = useRef<HTMLElement>(null);
  // The item a pointer pressed while it stays over the strip: what it chooses is the press's.
  const pressed = useRef<Element | null>(null);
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
      const press = pressed.current;
      const byPress =
        press !== null && chosen !== null && (chosen.contains(press) || press.contains(chosen));
      if (chosen && (!byPress || !wholeIn(strip, chosen))) itemInView(strip, chosen, byPress);
      // The press's choice has settled: the next change is the address's.
      if (byPress) pressed.current = null;
      measure();
    };
    chosenInView();
    strip.addEventListener("scroll", measure, { passive: true });
    // A press elsewhere ends the strip's: on touch, the pointer leaves before the tap's click,
    // so leaving the strip cannot be what ends it (re-check minor 4).
    const elsewhere = (event: PointerEvent) => {
      if (!(event.target instanceof Node && strip.contains(event.target))) pressed.current = null;
    };
    document.addEventListener("pointerdown", elsewhere, true);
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
      document.removeEventListener("pointerdown", elsewhere, true);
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
        onPointerDown: (event) => {
          pressed.current = event.target instanceof Element ? event.target : null;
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
