import { useEffect, useMemo, useRef } from "react";
import { type Action, bind, useActions } from "@/lib/actions";

/** The page's one list that keys pressed outside any list move through. */
export interface PrimaryList {
  step(to: "next" | "previous"): void;
  openActive(): void;
  /** The list's current row, which must be shown for the keys to act. */
  element(): HTMLElement | null;
}

/**
 * The keys a primary list takes from the page (product principle 6): j and k from anywhere but a
 * field, a dialog, or a menu; the arrows and Enter only from no control, where they would otherwise
 * do nothing.
 */
const listKeys = (list: { current: PrimaryList | undefined }): Action[] => {
  const element = () => list.current?.element() ?? null;
  const step = (to: "next" | "previous") => () => list.current?.step(to);
  const of = (id: string, label: string, run: () => void, key: Action["key"]): Action => ({
    id,
    label,
    key,
    scope: "page",
    kind: "focus",
    element,
    run,
  });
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
  useActions(useMemo(() => (on ? listKeys(latest) : []), [on]));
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
