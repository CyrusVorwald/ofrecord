import { useRouter } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { recalledCursor, rememberCursor, usePrimaryList } from "@/lib/list-cursor";
import { extend, nonePicked, type Picked, pickAll, pickOnly, prune, toggle } from "@/lib/selection";

export type Step = "next" | "previous" | "first" | "last";

export interface ListNavigationOptions {
  /** The page's primary list: j and k, and from no control the arrows and Enter, move through it from anywhere on the page, and Back returns to the row it left. */
  primary?: boolean;
  /** Called with the row each key moves the cursor to. */
  onMove?: ((id: string) => void) | undefined;
  /** The row a choice outside the list, as the address holds it, puts the cursor on once it is shown. */
  at?: string | undefined;
  /**
   * The rows may be selected to act on together: X, Shift with J or K, and Cmd with A; given a
   * test, only the rows it passes.
   */
  selectable?: boolean | ((id: string) => boolean);
  /**
   * What the selection holds a row by, where its id may change while it stays the same row, as an
   * assignment's does once taken; by its id when not given.
   */
  selectionKey?: ((id: string) => string) | undefined;
}

/** The rows selected beside the cursor, and the ways to change them. */
export interface RowSelection {
  ids: ReadonlySet<string>;
  /** Selects or lets go of `id`; with `range`, extends the selection to it instead. */
  toggle(id: string, range?: boolean): void;
  /** Moves the cursor a row and extends the selection to the row it lands on. */
  extend(to: "next" | "previous"): void;
  all(): void;
  clear(): void;
  /** Leaves only `ids` selected. */
  only(ids: Iterable<string>): void;
}

/**
 * Keyboard movement through a list (product principle 6), as a roving tabindex: the list is one
 * tab stop, arrow keys or j and k move between its items, Home and End go to either end, and Enter
 * opens the item in focus, by `onOpen` or, without it, as the item opens itself (a link). Only the
 * item's own keys count, not those of a control inside it. Items are known by id, so the one in
 * focus stays so when rows above it come or go, and when it goes the row after it takes its place,
 * else the one before. Each item spreads `itemProps(id)`, which marks the cursor's row
 * `data-active` once the list is in use. `step` and `openActive` move and open from outside the
 * list; the first step only puts focus on the cursor's row. `focusFirstLoaded()`, called as more
 * items are asked for, moves focus to the first item the page brings, wherever it lands; once
 * `loading` has begun and ends without one, the request lapses.
 */
export function useListNavigation(
  ids: string[],
  onOpen?: (id: string) => void,
  loading = false,
  {
    primary = false,
    onMove,
    at,
    selectable: canSelect = false,
    selectionKey: keyOf = (id) => id,
  }: ListNavigationOptions = {},
) {
  const selectable = canSelect !== false;
  // The rows that may be selected, in the order shown, by what the selection holds them by.
  const selectableIds = typeof canSelect === "function" ? ids.filter(canSelect) : ids;
  const order = selectableIds.map(keyOf);
  const [active, setActive] = useState<string | undefined>(undefined);
  const [chosen, setPicked] = useState<Picked>(nonePicked);
  // The rows not in the list are not selected, as the cursor leaves a row that went; a row gone a
  // moment, as a taken row is between its old assignment and its new one, is selected again.
  const picked = prune(chosen, order);
  const pickedIds = new Set(selectableIds.filter((id) => picked.ids.has(keyOf(id))));
  const [engaged, setEngaged] = useState(false);
  const items = useRef(new Map<string, HTMLElement>());
  const before = useRef(ids);
  const current = cursorIn(ids, active, before.current);
  useLayoutEffect(() => {
    before.current = ids;
    if (current !== active && active !== undefined) setActive(current);
  });
  const entry = useHistoryEntry();
  const held = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (at === held.current || at === undefined || !ids.includes(at)) return;
    held.current = at;
    setActive(at);
    setEngaged(true);
  });

  const focus = (id: string, options?: FocusOptions) => {
    setActive(id);
    setEngaged(true);
    const element = items.current.get(id);
    element?.focus(options);
    if (!options?.preventScroll) element?.scrollIntoView?.({ block: "nearest" });
  };
  const move = (id: string) => {
    focus(id);
    onMove?.(id);
  };
  const remember = (id: string) => {
    const key = primary && entry();
    if (key) rememberCursor(key, { id, index: ids.indexOf(id) });
  };
  useRecall(primary ? entry : undefined, ids, at, (id) => {
    setActive(id);
    setEngaged(true);
    if (landed()) focus(id, { preventScroll: true });
  });

  const asked = useRef<{ before: Set<string>; began: boolean } | null>(null);
  useEffect(() => {
    const request = asked.current;
    if (!request) return;
    const next = ids.find((id) => !request.before.has(id));
    if (next !== undefined) move(next);
    request.began ||= loading;
    if (next !== undefined || (request.began && !loading)) asked.current = null;
  });

  const step = (to: Step) => {
    if (current === undefined) return;
    const stay = !engaged && (to === "next" || to === "previous");
    const next = stay ? current : ids[stepTo(to, ids.indexOf(current), ids.length)];
    if (next !== undefined) move(next);
  };
  const extendTo = (next: string | undefined) => {
    if (current === undefined) return;
    const to = next ?? current;
    setPicked(extend(picked, order, keyOf(current), keyOf(to)));
    move(to);
  };
  const selection: RowSelection = {
    ids: pickedIds,
    toggle: (id, range = false) =>
      setPicked(
        range && current !== undefined
          ? extend(picked, order, keyOf(current), keyOf(id))
          : selectableIds.includes(id)
            ? toggle(picked, keyOf(id))
            : picked,
      ),
    // From the anchor, else the cursor's row, to the row it moves to, as Linear's Shift with ↓.
    extend: (to) => {
      if (current !== undefined) extendTo(ids[stepTo(to, ids.indexOf(current), ids.length)]);
    },
    all: () => setPicked(pickAll(order)),
    clear: () => setPicked(nonePicked),
    only: (kept) => setPicked(pickOnly([...kept].map(keyOf))),
  };
  const openActive = () => {
    if (current === undefined) return;
    if (!engaged) return step("first");
    setEngaged(true);
    if (onOpen) onOpen(current);
    else items.current.get(current)?.click();
  };
  usePrimaryList(
    primary
      ? {
          step,
          openActive,
          element: () => (current === undefined ? null : (items.current.get(current) ?? null)),
          ...(selectable
            ? {
                selection: {
                  toggle: () => current !== undefined && selection.toggle(current),
                  extend: selection.extend,
                  all: selection.all,
                  clear: selection.clear,
                  count: pickedIds.size,
                },
              }
            : {}),
        }
      : undefined,
  );

  const itemProps = (id: string) => ({
    ref: (element: HTMLElement | null) => {
      if (element) items.current.set(id, element);
      else items.current.delete(id);
    },
    tabIndex: id === current ? 0 : -1,
    "data-active": engaged && id === current ? "" : undefined,
    onFocus: () => {
      setActive(id);
      setEngaged(true);
      remember(id);
    },
    onKeyDown: (event: KeyboardEvent) => {
      const pressed = rowKey(event, ids, id, selectable, onOpen !== undefined);
      if (!pressed) return;
      // At either end the key still belongs to the list, so the page does not scroll.
      event.preventDefault();
      if (pressed.kind === "open") onOpen?.(id);
      else if (pressed.kind === "extend") extendTo(pressed.to);
      else if (pressed.to !== undefined) move(pressed.to);
    },
  });

  return {
    itemProps,
    focusFirstLoaded: () => {
      asked.current = { before: new Set(ids), began: false };
    },
    step,
    openActive,
    active: current,
    selection,
  };
}

/**
 * The cursor's row among `ids`: `active` while it is there; when it has gone, the row that followed
 * it in `before` and is still here, else the one that preceded it, else the first.
 */
function cursorIn(ids: string[], active: string | undefined, before: string[]) {
  if (active === undefined || ids.includes(active)) return active ?? ids[0];
  const at = before.indexOf(active);
  const present = (id: string) => ids.includes(id);
  if (at === -1) return ids[0];
  return before.slice(at + 1).find(present) ?? before.slice(0, at).findLast(present) ?? ids[0];
}

/** The index a step goes to from `index` of `length`, held within the list. */
const stepTo = (to: Step, index: number, length: number) =>
  ({
    next: Math.min(index + 1, length - 1),
    previous: Math.max(index - 1, 0),
    first: 0,
    last: length - 1,
  })[to];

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

/**
 * What a key pressed on row `id` itself does, not on a control inside it, and not held with Alt,
 * Ctrl, or Cmd: moves the cursor to the row `to`, beyond either end none; extends the selection to
 * it, by Shift with J or K or with an arrow, where the rows may be selected; or opens the row.
 */
function rowKey(
  event: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "target" | "currentTarget"
  >,
  ids: string[],
  id: string,
  selectable: boolean,
  opens: boolean,
): { kind: "move" | "extend"; to: string | undefined } | { kind: "open" } | undefined {
  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey)
    return undefined;
  const extending = selectable && event.shiftKey;
  const key = extending && event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const target = targetOf(key, ids.indexOf(id), ids.length);
  if (target !== undefined) return { kind: extending ? "extend" : "move", to: ids[target] };
  return event.key === "Enter" && opens ? { kind: "open" } : undefined;
}

/** Focus is nowhere in particular: on the page's body or its content, where a page lands. */
const landed = () => {
  const at = document.activeElement;
  return !at || at === document.body || at.id === "main";
};

/** The history entry the page is shown under, read when asked; none outside a router. */
function useHistoryEntry() {
  const router = useRouter({ warn: false });
  return () => router?.history.location.state.__TSR_key;
}

/**
 * Once the list has rows, puts the cursor where it was when the reader left this history entry:
 * on the same row if it is still there, else on the row now at its place; with none, on the row
 * `held` names, as an address that replaced the entry holds it. Again a frame later, for a page
 * whose arrival moved focus after the rows were drawn.
 */
function useRecall(
  entry: (() => string | undefined) | undefined,
  ids: string[],
  held: string | undefined,
  recall: (id: string) => void,
) {
  const pending = useRef(entry !== undefined);
  useLayoutEffect(() => {
    if (!(pending.current && entry && ids.length)) return;
    pending.current = false;
    const key = entry();
    const id = recalledRow(ids, key ? recalledCursor(key) : undefined, held);
    if (id === undefined) return;
    recall(id);
    requestAnimationFrame(() => recall(id));
  });
}

/** The row a recalled cursor `at` lands on among `ids`, else the row `held` names while it is there. */
function recalledRow(
  ids: string[],
  at: { id: string; index: number } | undefined,
  held: string | undefined,
) {
  if (at) return ids.includes(at.id) ? at.id : ids[Math.min(at.index, ids.length - 1)];
  return held !== undefined && ids.includes(held) ? held : undefined;
}
