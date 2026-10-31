import { type RefObject, useLayoutEffect, useRef } from "react";

/** Where focus goes as a layer closes: the control that opened it unless told otherwise. */
export type FinalFocus = RefObject<HTMLElement | null> | (() => HTMLElement | null | boolean);

/** The layers a focus return may take focus out of: what still holds focus as one closes. */
const LAYERS = '[role="dialog"], [role="alertdialog"], [data-slot="popover-content"]';

/** A menu's popup, or a list a combobox or the palette shows: what a layer's opener may sit in. */
const MENUS = '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"]';

/** The control focused last outside every menu: the menu's own trigger, while a menu is open. */
let outsideMenus: HTMLElement | null = null;
let listening = false;

const listen = () => {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener(
    "focusin",
    (event) => {
      const at = event.target;
      if (at instanceof HTMLElement && !at.closest(MENUS)) outsideMenus = at;
    },
    true,
  );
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
 * once the menu closes), the control focused before the menu, its trigger (review S3).
 */
const openerNow = (): HTMLElement | null => {
  const at = document.activeElement;
  if (!(at instanceof HTMLElement) || at === document.body) return null;
  return at.closest(MENUS) ? outsideMenus : at;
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
