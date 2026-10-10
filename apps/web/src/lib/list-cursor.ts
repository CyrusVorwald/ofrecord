import { useEffect, useRef } from "react";

/** What a key pressed on the page does to its primary list. */
export type PageKey = "next" | "previous" | "open";

/** The page's one list that keys pressed outside any list move through. */
export interface PrimaryList {
  step(to: "next" | "previous"): void;
  openActive(): void;
  visible(): boolean;
}

type PressedKey = Pick<
  KeyboardEvent,
  "key" | "defaultPrevented" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing"
> & { target: EventTarget | null };

/** Where keys belong to something else: a field, a dialog, a menu, a list box, or what is inert. */
const FENCED =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], [inert]';
const ANYWHERE: Record<string, PageKey> = { j: "next", k: "previous" };
const FROM_NO_CONTROL: Record<string, PageKey> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Enter: "open",
};

const elementOf = (target: EventTarget | null) =>
  typeof Element !== "undefined" && target instanceof Element ? target : null;

/** A press something else already took, held with a modifier, or composing text. */
const heldOrTaken = (event: PressedKey) =>
  event.defaultPrevented ||
  event.altKey ||
  event.ctrlKey ||
  event.metaKey ||
  event.isComposing ||
  event.shiftKey;

/**
 * No control: the page's body, its content, or a heading that takes focus to be read from (a
 * requirement's name), where the arrows would only scroll and Enter does nothing.
 */
const noControl = (target: Element | null) =>
  !target ||
  target === document.body ||
  target.id === "main" ||
  (/^H[1-6]$/.test(target.tagName) && (target as HTMLElement).tabIndex === -1);

/**
 * What a key pressed on the page asks of its primary list, if anything: j and k from anywhere but a
 * field, a dialog, or a menu; the arrows and Enter only from no control, where they would otherwise
 * do nothing. A key something before took, one held with a modifier or Shift, or one composing
 * text is left alone, as are "/" and Escape.
 */
export function pageKey(event: PressedKey): PageKey | undefined {
  if (heldOrTaken(event)) return undefined;
  const target = elementOf(event.target);
  if (target?.closest(FENCED)) return undefined;
  return ANYWHERE[event.key] ?? (noControl(target) ? FROM_NO_CONTROL[event.key] : undefined);
}

let primary: PrimaryList | undefined;

// Once, as the palette's shortcut is: after React's own handlers, so a row or the document viewer
// that took the key has already prevented it.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    const list = primary;
    const key = list && pageKey(event);
    if (!(list && key && list.visible())) return;
    event.preventDefault();
    if (key === "open") list.openActive();
    else list.step(key);
  });
}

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
  useEffect(() => {
    if (!on) return;
    const registered: PrimaryList = {
      step: (to) => latest.current?.step(to),
      openActive: () => latest.current?.openActive(),
      visible: () => latest.current?.visible() ?? false,
    };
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
