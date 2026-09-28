import { type KeyboardEvent, useRef, useState } from "react";

/**
 * Keyboard movement through a list (product principle 6), as a roving tabindex: the list is one
 * tab stop, arrow keys or j and k move between its items, Home and End go to either end, and Enter
 * opens the item in focus. Each item spreads `itemProps(index)`.
 */
export function useListNavigation(count: number, onOpen: (index: number) => void) {
  const [active, setActive] = useState(0);
  const items = useRef<(HTMLElement | null)[]>([]);
  const current = Math.min(active, Math.max(count - 1, 0));

  const move = (index: number) => {
    const next = Math.min(Math.max(index, 0), count - 1);
    setActive(next);
    items.current[next]?.focus();
  };

  const itemProps = (index: number) => ({
    ref: (element: HTMLElement | null) => {
      items.current[index] = element;
    },
    tabIndex: index === current ? 0 : -1,
    onFocus: () => setActive(index),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = {
        ArrowDown: index + 1,
        j: index + 1,
        ArrowUp: index - 1,
        k: index - 1,
        Home: 0,
        End: count - 1,
      }[event.key];
      if (target !== undefined) {
        event.preventDefault();
        move(target);
      } else if (event.key === "Enter") {
        event.preventDefault();
        onOpen(index);
      }
    },
  });

  return { itemProps };
}
