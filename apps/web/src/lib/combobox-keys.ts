import type { KeyboardEvent } from "react";

/** A key event as Base UI hands it to a part's own handler, which may skip Base UI's. */
export type BaseUIKeyEvent = KeyboardEvent<HTMLElement> & { preventBaseUIHandler: () => void };

/**
 * A combobox field's key handler that passes Escape on while its list is closed. Base UI's
 * combobox clears the field's choice on that Escape and keeps the key, so the dialog, popover or
 * card around the field never hears it; here Escape only closes the list, and once it is closed
 * the layer around the field takes it, as on every other field. A list still closing counts as
 * closed: `aria-expanded` follows Base UI's open state, false from the moment it closes, while its
 * own Escape branch waits until the list is unmounted, so a key pressed during the closing
 * animation reaches the layer too.
 */
export function passEscapeWhenClosed(event: BaseUIKeyEvent) {
  if (event.key === "Escape" && event.currentTarget.getAttribute("aria-expanded") !== "true")
    event.preventBaseUIHandler();
}

/**
 * A combobox field's key handler that has Enter choose the first row shown when none is
 * highlighted. Base UI highlights the first match as the query changes, but not a row drawn after
 * it, as a group read once the menu is open; Linear's filter menu always has its first row
 * highlighted, so Enter acts on the row the reader sees first. With no row shown it does nothing.
 */
export function chooseFirstOnEnter(event: BaseUIKeyEvent) {
  const field = event.currentTarget;
  if (event.key !== "Enter" || field.getAttribute("aria-activedescendant")) return;
  const list = field.getAttribute("aria-controls");
  const first = list && field.ownerDocument.getElementById(list)?.querySelector('[role="option"]');
  if (!(first instanceof HTMLElement)) return;
  event.preventBaseUIHandler();
  event.preventDefault();
  first.click();
}
