import type { KeyboardEvent } from "react";

/** A key event as Base UI hands it to a part's own handler, which may skip Base UI's. */
type BaseUIKeyEvent = KeyboardEvent<HTMLElement> & { preventBaseUIHandler: () => void };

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
