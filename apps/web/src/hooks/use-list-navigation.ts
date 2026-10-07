import { type KeyboardEvent, useEffect, useRef, useState } from "react";

/**
 * Keyboard movement through a list (product principle 6), as a roving tabindex: the list is one
 * tab stop, arrow keys or j and k move between its items, Home and End go to either end, and Enter
 * opens the item in focus, by `onOpen` or, without it, as the item opens itself (a link). Only the
 * item's own keys count, not those of a control inside it. Items are known by id, so the one in
 * focus stays so when rows above it come or go. Each item spreads `itemProps(id)`.
 * `focusFirstLoaded()`, called as more items are asked for, moves focus to the first item the page
 * brings, wherever it lands; once `loading` has begun and ends without one, the request lapses.
 */
export function useListNavigation(ids: string[], onOpen?: (id: string) => void, loading = false) {
  const [active, setActive] = useState<string | undefined>(undefined);
  const items = useRef(new Map<string, HTMLElement>());
  const current = active !== undefined && ids.includes(active) ? active : ids[0];

  const focus = (id: string) => {
    setActive(id);
    items.current.get(id)?.focus();
  };
  const asked = useRef<{ before: Set<string>; began: boolean } | null>(null);
  useEffect(() => {
    const request = asked.current;
    if (!request) return;
    const next = ids.find((id) => !request.before.has(id));
    if (next !== undefined) focus(next);
    request.began ||= loading;
    if (next !== undefined || (request.began && !loading)) asked.current = null;
  });

  const itemProps = (id: string) => ({
    ref: (element: HTMLElement | null) => {
      if (element) items.current.set(id, element);
      else items.current.delete(id);
    },
    tabIndex: id === current ? 0 : -1,
    onFocus: () => setActive(id),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey)
        return;
      const target = targetOf(event.key, ids.indexOf(id), ids.length);
      if (target !== undefined) {
        // At either end the key still belongs to the list, so the page does not scroll.
        event.preventDefault();
        const next = ids[target];
        if (next !== undefined) focus(next);
      } else if (event.key === "Enter" && onOpen) {
        event.preventDefault();
        onOpen(id);
      }
    },
  });

  return {
    itemProps,
    focusFirstLoaded: () => {
      asked.current = { before: new Set(ids), began: false };
    },
  };
}

/** Where `key` moves focus from the item at `index` of `length`, beyond either end included. */
const targetOf = (key: string, index: number, length: number): number | undefined =>
  ({
    ArrowDown: index + 1,
    j: index + 1,
    ArrowUp: index - 1,
    k: index - 1,
    Home: 0,
    End: length - 1,
  })[key];
