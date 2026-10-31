import { type RefObject, useLayoutEffect, useRef } from "react";

/** Where focus goes as a layer closes: the control that opened it unless told otherwise. */
export type FinalFocus = RefObject<HTMLElement | null> | (() => HTMLElement | null | boolean);

/** The layers a focus return may take focus out of: what still holds focus as one closes. */
const LAYERS = '[role="dialog"], [role="alertdialog"], [data-slot="popover-content"]';

/** A menu's popup, or a list a combobox or the palette shows: what a layer's opener may sit in. */
const MENUS = '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"]';

/** What a press or focus last reached outside every menu and layer, and when. */
interface Reached {
  element: HTMLElement;
  at: number;
}

/** The control focused last outside every menu: the menu's own trigger, while a menu is open. */
let focused: Reached | null = null;
/**
 * The control or row a press last reached outside every menu: Safari focuses no button on a click
 * and a long press focuses nothing, so a press, not focus, says what opened a menu (review M2).
 */
let pressed: Reached | null = null;
let listening = false;

/** What a press reached: the control under it, else the row or list item it was on. */
const pressTarget = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest<HTMLElement>(
        'button, a[href], [role="button"], [role="row"], [role="option"], li, [tabindex]',
      )
    : null;

/**
 * A control outside every menu, inside a layer too: a dialog opened from a control in another
 * layer returns there, where Safari's click focused nothing (eow-d re-check).
 */
const outside = (element: HTMLElement | null) =>
  element && !element.closest(MENUS) ? element : null;

const listen = () => {
  if (listening || typeof document === "undefined") return;
  listening = true;
  const onFocus = (event: Event) => {
    const at = event.target instanceof HTMLElement ? outside(event.target) : null;
    if (at) focused = { element: at, at: performance.now() };
  };
  const onPress = (event: Event) => {
    const at = outside(pressTarget(event.target));
    if (at) pressed = { element: at, at: performance.now() };
  };
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("contextmenu", onPress, true);
};

/** A field typed in: never where a press elsewhere returns focus, which would raise a keyboard. */
const typing = (element: HTMLElement) =>
  element.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable]');

/**
 * What a menu was opened from: the control pressed or focused last outside it, whichever came
 * later; a field focused before an unrelated press is never it.
 */
const beforeMenu = (): HTMLElement | null => {
  const last = [pressed, focused]
    .filter((r): r is Reached => r?.element.isConnected === true)
    .sort((x, y) => y.at - x.at)[0];
  if (!last) return null;
  if (typing(last.element) && pressed?.element.isConnected && last !== pressed)
    return pressed.element;
  return last.element;
};

/**
 * Whether focus already sits on a live control outside every layer, as when a create's own write
 * moved it to the new row, or the person has tabbed on since: a late return must not take it back.
 */
const focusMovedOn = () => {
  const at = document.activeElement;
  return (
    at instanceof HTMLElement &&
    at !== document.body &&
    at.id !== "main" &&
    at.isConnected &&
    !at.closest(LAYERS)
  );
};

/**
 * What opened a layer, read as it opens: the focused control, or, when that is a menu's item (gone
 * once the menu closes) or nothing is focused, the control or row the press that opened the menu
 * reached, or the one focused before it (review S3, M2).
 */
const openerNow = (): HTMLElement | null => {
  const at = document.activeElement;
  // Nothing focused (Safari's click, a long press) or a menu's item: what the press reached.
  if (!(at instanceof HTMLElement) || at === document.body || at.id === "main") return beforeMenu();
  return at.closest(MENUS) ? beforeMenu() : at;
};

/** Where focus goes back to: `focus`'s element, else the opener while it is shown, else the page. */
export function returnTarget(
  focus: FinalFocus | undefined,
  opener: HTMLElement | null,
): HTMLElement | null {
  const named = typeof focus === "function" ? focus() : focus?.current;
  if (named === false) return null;
  if (named instanceof HTMLElement) return named;
  if (opener?.isConnected) return opener;
  return document.getElementById("main");
}

/**
 * Every layer's focus return (docs/client-architecture.md, Layers, not reveals, invariant 4): the
 * opener is read as the layer opens, so a layer opened from a menu's item returns to the menu's
 * control, never to the body, with no caller naming it; `focus` names another place (the row its
 * act moved to), and `false` from it leaves focus where the layer's act put it. Focus already moved
 * on to a live control outside the layer, or into another layer, stays there (review S6). Answers
 * Base UI's `finalFocus`, the opener for a layer that returns focus itself, and `popup`, the ref
 * the layer's popup takes (`layer` where it has its own).
 */
export function useReturnFocus(
  open: boolean,
  focus: FinalFocus | undefined,
  layer?: RefObject<HTMLDivElement | null>,
) {
  listen();
  const opener = useRef<HTMLElement | null>(null);
  const own = useRef<HTMLDivElement | null>(null);
  const popup = layer ?? own;
  useLayoutEffect(() => {
    if (open) opener.current = openerNow();
  }, [open]);
  const finalFocus = (): HTMLElement | boolean => {
    if (focusMovedOn() || focusInAnother(popup.current)) return false;
    const named = typeof focus === "function" ? focus() : focus?.current;
    if (named === false) return false;
    return returnTarget(focus, opener.current) ?? true;
  };
  return { finalFocus, opener, popup };
}

/**
 * Whether focus sits in a layer other than `popup`, as when a popover's choice opened a question
 * as the popover closed: the question keeps it (review S3, the role chip's last-admin question).
 */
const focusInAnother = (popup: HTMLElement | null) => {
  const at = document.activeElement;
  return at instanceof HTMLElement && !popup?.contains(at) && at.closest(LAYERS) !== null;
};
