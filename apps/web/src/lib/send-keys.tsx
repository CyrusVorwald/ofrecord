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
 * presses the send button, the element `buttonId` when given, else the form's own submit, so a
 * disabled one sends nothing and a send already out is not sent twice. Only a key it sends with
 * goes no further, so a form around a dialog's does not send too, and any other key passes on.
 */
export const onSendKey =
  (buttonId?: string) =>
  (event: KeyboardEvent): void => {
    if (!isSendKey(event)) return;
    const button = buttonId ? document.getElementById(buttonId) : null;
    const form =
      !buttonId && event.currentTarget instanceof HTMLFormElement ? event.currentTarget : null;
    if (!button && !form) return;
    event.preventDefault();
    event.stopPropagation();
    if (button) button.click();
    else form?.requestSubmit();
  };

/** The send key, as a desktop shows it beside its button. */
export const SendKeyHint = ({ className }: { className?: string }) => (
  <Kbd aria-hidden className={className}>
    {SEND_KEY.display}
  </Kbd>
);
