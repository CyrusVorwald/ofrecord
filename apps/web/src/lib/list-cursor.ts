import { useEffect, useMemo, useRef } from "react";
import { type Action, bind, ESCAPE_RANK, useActions } from "@/lib/actions";

/** The page's one list that keys pressed outside any list move through. */
export interface PrimaryList {
  step(to: "next" | "previous"): void;
  openActive(): void;
  /** The list's current row, which must be shown for the keys to act. */
  element(): HTMLElement | null;
  /** Where its rows may be selected: the keys that select, and how many are. */
  selection?: {
    toggle(): void;
    extend(to: "next" | "previous"): void;
    all(): void;
    clear(): void;
    count: number;
  };
}

/** The keys that select rows, as Linear's: X, Shift with J or K or an arrow, Cmd with A. */
export const SELECT_KEYS = {
  toggle: bind("x"),
  next: bind("J", { shift: true }),
  previous: bind("K", { shift: true }),
  all: bind("a", { mod: true }),
};

type ListRef = { current: PrimaryList | undefined };

/** A key of the list's, which acts while its current row is shown. */
const keyOf =
  (list: ListRef) =>
  (id: string, label: string, run: () => void, key: Action["key"]): Action => ({
    id,
    label,
    key,
    scope: "page",
    kind: "focus",
    element: () => list.current?.element() ?? null,
    run,
  });

/**
 * The keys a primary list takes from the page (product principle 6): j and k from anywhere but a
 * field, a dialog, or a menu; the arrows and Enter only from no control, where they would otherwise
 * do nothing.
 */
const listKeys = (list: ListRef): Action[] => {
  const step = (to: "next" | "previous") => () => list.current?.step(to);
  const of = keyOf(list);
  return [
    of("list-next", "Next row", step("next"), bind("j")),
    of("list-previous", "Previous row", step("previous"), bind("k")),
    of("list-down", "Next row", step("next"), bind("ArrowDown", { fromNoControl: true })),
    of("list-up", "Previous row", step("previous"), bind("ArrowUp", { fromNoControl: true })),
    of(
      "list-open",
      "Open the row",
      () => list.current?.openActive(),
      bind("Enter", { fromNoControl: true }),
    ),
  ];
};

/** The keys that select the list's rows, while its rows may be selected. */
function selectKeys(list: ListRef, any: boolean): Action[] {
  const selection = () => list.current?.selection;
  const extend = (to: "next" | "previous") => () => selection()?.extend(to);
  const of = keyOf(list);
  return [
    of("select-row", "Select the row", () => selection()?.toggle(), SELECT_KEYS.toggle),
    of("select-next", "Select down", extend("next"), SELECT_KEYS.next),
    of("select-previous", "Select up", extend("previous"), SELECT_KEYS.previous),
    of(
      "select-down",
      "Select down",
      extend("next"),
      bind("ArrowDown", { shift: true, fromNoControl: true }),
    ),
    of(
      "select-up",
      "Select up",
      extend("previous"),
      bind("ArrowUp", { shift: true, fromNoControl: true }),
    ),
    {
      ...of("select-all", "Select every row", () => selection()?.all(), SELECT_KEYS.all),
      element: undefined,
    },
    {
      id: "clear-selection",
      label: "Clear the selection",
      key: bind("Escape"),
      rank: ESCAPE_RANK.selected,
      scope: "page",
      kind: "focus",
      enabled: any,
      disabledReason: any ? undefined : "No rows are selected.",
      run: () => selection()?.clear(),
    },
  ];
}

let primary: object | undefined;

/**
 * Makes `list` the page's primary list while the caller is shown, unless `list` is undefined. One
 * page has one; another registered beside it takes over, with a warning in development.
 */
export function usePrimaryList(list: PrimaryList | undefined) {
  const latest = useRef(list);
  useEffect(() => {
    latest.current = list;
  });
  const on = list !== undefined;
  const selectable = list?.selection !== undefined;
  // Made again as the selection starts or ends, so Escape answers only while rows are selected.
  const any = (list?.selection?.count ?? 0) > 0;
  useActions(
    useMemo(
      () => (on ? [...(selectable ? selectKeys(latest, any) : []), ...listKeys(latest)] : []),
      [on, selectable, any],
    ),
  );
  useEffect(() => {
    if (!on) return;
    const registered = {};
    if (primary && import.meta.env.DEV)
      console.warn("A page has one primary list; this one replaced another.");
    primary = registered;
    return () => {
      if (primary === registered) primary = undefined;
    };
  }, [on]);
}

/** Where the cursor was, by history entry, for the life of the tab. */
const cursors = new Map<string, { id: string; index: number }>();

export function rememberCursor(entry: string, at: { id: string; index: number }) {
  cursors.set(entry, at);
}

export function recalledCursor(entry: string): { id: string; index: number } | undefined {
  return cursors.get(entry);
}
