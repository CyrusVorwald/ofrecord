import type { KeyboardEvent } from "react";

/** A key event as Base UI hands it to a part's own handler, which may skip Base UI's. */
type BaseUIKeyEvent = KeyboardEvent<HTMLElement> & { preventBaseUIHandler: () => void };

/**
 * A combobox field's key handler that passes Escape on while its list is closed. Base UI's
 * combobox clears the field's choice on that Escape and keeps the key, so the dialog, popover or
 * card around the field never hears it; here Escape only closes the list, and once it is closed
 * the layer around the field takes it, as on every other field.
 */
export function passEscapeWhenClosed(event: BaseUIKeyEvent) {
  if (event.key === "Escape" && event.currentTarget.getAttribute("aria-expanded") !== "true")
    event.preventBaseUIHandler();
}
