import { type KeyboardEvent, useEffect, useRef, useState } from "react";

/**
 * Keyboard movement through a list (product principle 6), as a roving tabindex: the list is one
 * tab stop, arrow keys or j and k move between its items, Home and End go to either end, and Enter
 * opens the item in focus. Items are known by id, so the one in focus stays so when rows above it
 * come or go. Each item spreads `itemProps(id)`. `focusFirstLoaded()`, called as more items are
 * asked for, moves focus to the first of them once they arrive, so Show more leaves it there.
 */
export function useListNavigation(ids: string[], onOpen: (id: string) => void) {
  const [active, setActive] = useState<string | undefined>(undefined);
  const items = useRef(new Map<string, HTMLElement>());
  const current = active !== undefined && ids.includes(active) ? active : ids[0];

  const focus = (id: string) => {
    setActive(id);
    items.current.get(id)?.focus();
  };
  const firstLoaded = useRef<number | null>(null);
  useEffect(() => {
    const next = firstLoaded.current === null ? undefined : ids[firstLoaded.current];
    if (next === undefined) return;
    firstLoaded.current = null;
    focus(next);
  });
  const move = (index: number) => {
    const next = ids[Math.min(Math.max(index, 0), ids.length - 1)];
    if (next !== undefined) focus(next);
  };

  const itemProps = (id: string) => ({
    ref: (element: HTMLElement | null) => {
      if (element) items.current.set(id, element);
      else items.current.delete(id);
    },
    tabIndex: id === current ? 0 : -1,
    onFocus: () => setActive(id),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const index = ids.indexOf(id);
      const target = {
        ArrowDown: index + 1,
        j: index + 1,
        ArrowUp: index - 1,
        k: index - 1,
        Home: 0,
        End: ids.length - 1,
      }[event.key];
      if (target !== undefined) {
        event.preventDefault();
        move(target);
      } else if (event.key === "Enter") {
        event.preventDefault();
        onOpen(id);
      }
    },
  });

  return {
    itemProps,
    focusFirstLoaded: () => {
      firstLoaded.current = ids.length;
    },
  };
}
