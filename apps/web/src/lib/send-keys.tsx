import { Kbd } from "@ofrecord/ui/components/kbd";
import type { KeyboardEvent } from "react";
import { bind } from "@/lib/actions";

/** Cmd or Ctrl with Enter, which sends a form from any of its fields, a long text's included. */
export const SEND_KEY = bind("Enter", { mod: true });

/** Whether a key is still composing text (an IME's candidate list), which no shortcut takes. */
export const composing = (event: KeyboardEvent): boolean =>
  event.nativeEvent.isComposing || event.keyCode === 229;

/** Whether a key is the send key, Cmd or Ctrl with Enter, and not the end of a composition. */
export const isSendKey = (event: KeyboardEvent): boolean =>
  event.key === "Enter" && (event.metaKey || event.ctrlKey) && !composing(event);

/**
 * The one handler of the send key (final review I11), heard by a form or a page's region: it
 * presses the send button, the element `buttonId` when given, else the form's own submit button,
 * so one disabled, or checking what it sends, sends nothing (never `requestSubmit`, which a
 * disabled button does not stop), and a send already out is not sent twice. Only the key it
 * answers goes no further, so a form around a dialog's does not send too; any other key passes on.
 */
export const onSendKey =
  (buttonId?: string) =>
  (event: KeyboardEvent): void => {
    if (!isSendKey(event)) return;
    const form =
      !buttonId && event.currentTarget instanceof HTMLFormElement ? event.currentTarget : null;
    const button = buttonId
      ? document.getElementById(buttonId)
      : form?.querySelector<HTMLElement>('button[type="submit"]');
    if (!button) return;
    // A send that waits (disabled, or "Checking…" until its confirmation shows) sends nothing,
    // and the key goes no further: the press is not queued (interaction standard EF-1; review B1).
    event.preventDefault();
    event.stopPropagation();
    if (unavailable(button)) return;
    button.click();
  };

/** A send button that does not send now: disabled, natively or as Base UI marks a focusable one. */
const unavailable = (button: HTMLElement) =>
  (button as HTMLButtonElement).disabled ||
  button.getAttribute("aria-disabled") === "true" ||
  button.hasAttribute("data-disabled");

/** The send key, as a desktop shows it beside its button. */
export const SendKeyHint = ({ className }: { className?: string }) => (
  <Kbd aria-hidden className={className}>
    {SEND_KEY.display}
  </Kbd>
);
