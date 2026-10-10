import { useEffect, useRef } from "react";

/** What a key on a row does: take or release it (2), or snooze or unsnooze it. */
export type RowKey = "take" | "release" | "snooze" | "unsnooze";
/** What a key pressed on the page does: to its primary list, or to the row it is on. */
export type PageKey = "next" | "previous" | "open" | RowKey;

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
const ANYWHERE: Record<string, PageKey> = { j: "next", k: "previous", t: "take", h: "snooze" };
/** The keys held with Shift the page takes: T, which gives back what the reader took, and H, which unsnoozes. */
const SHIFTED: Record<string, PageKey> = { T: "release", H: "unsnooze" };
const FROM_NO_CONTROL: Record<string, PageKey> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Enter: "open",
};

const elementOf = (target: EventTarget | null) =>
  typeof Element !== "undefined" && target instanceof Element ? target : null;

/** A press something else already took, held with a modifier, or composing text. */
const heldOrTaken = (event: PressedKey) =>
  event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing;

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
 * What a key pressed on the page asks, if anything: j and k move its primary list, t takes and
 * Shift with T releases (2), h snoozes and Shift with H unsnoozes, each from anywhere but a field,
 * a dialog, or a menu; the arrows and Enter move and open only from no control, where they would
 * otherwise do nothing. A key something before took, one held with a modifier or with Shift but T
 * and H, or one composing text is left alone, as are "/" and Escape.
 */
export function pageKey(event: PressedKey): PageKey | undefined {
  if (heldOrTaken(event)) return undefined;
  const target = elementOf(event.target);
  if (target?.closest(FENCED)) return undefined;
  if (event.shiftKey) return SHIFTED[event.key];
  return ANYWHERE[event.key] ?? (noControl(target) ? FROM_NO_CONTROL[event.key] : undefined);
}

/**
 * What t and Shift with T (2), and h and Shift with H, act on: a control's `take`, `release`,
 * `snooze`, or `unsnooze`, while `element`, its control, is shown. The list's current row outranks
 * the requirement open beside it, the same one, so the cursor follows the row the reader is on;
 * elsewhere the open requirement answers.
 */
export type ClaimTarget = Partial<Record<RowKey, (() => void) | undefined>> & {
  element: () => HTMLElement | null;
  rank: number;
};

const claimTargets = new Set<{ current: ClaimTarget | undefined }>();

/** The shown target that answers `key`, of the highest rank, the latest of equals. */
export function claimTargetFor(
  targets: Iterable<ClaimTarget>,
  key: RowKey,
  shown: (element: HTMLElement | null) => boolean,
): ClaimTarget | undefined {
  let found: ClaimTarget | undefined;
  for (const target of targets) {
    if (!target[key] || !shown(target.element())) continue;
    if (!found || target.rank >= found.rank) found = target;
  }
  return found;
}

/** Shown on the page: laid out, and not under what covers it. */
export const onScreen = (element: HTMLElement | null | undefined) =>
  !!element?.checkVisibility?.({ visibilityProperty: true }) && !element.closest("[inert]");

/** Makes `target` what t, h, and Shift with either act on while the caller is shown, unless undefined. */
export function useClaimKeys(target: ClaimTarget | undefined) {
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  });
  const on = target !== undefined;
  useEffect(() => {
    if (!on) return;
    claimTargets.add(latest);
    return () => {
      claimTargets.delete(latest);
    };
  }, [on]);
}

/** Acts on the row by the key, when a target answers it; whether one did. */
function claimByKey(key: RowKey) {
  const found = claimTargetFor(
    [...claimTargets].flatMap((held) => (held.current ? [held.current] : [])),
    key,
    onScreen,
  );
  found?.[key]?.();
  return found !== undefined;
}

const ROW_KEYS: Record<RowKey, true> = { take: true, release: true, snooze: true, unsnooze: true };
const isRowKey = (key: PageKey | undefined): key is RowKey => key !== undefined && key in ROW_KEYS;

let primary: PrimaryList | undefined;

// Once, as the palette's shortcut is: after React's own handlers, so a row or the document viewer
// that took the key has already prevented it.
if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    const key = pageKey(event);
    if (isRowKey(key)) {
      // A key held down acts once.
      if (!event.repeat && claimByKey(key)) event.preventDefault();
      return;
    }
    const list = primary;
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
