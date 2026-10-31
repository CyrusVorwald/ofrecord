import { Kbd } from "@ofrecord/ui/components/kbd";
import type { KeyboardEvent } from "react";
import { bind } from "@/lib/actions";

/** Cmd or Ctrl with Enter, which sends a form from any of its fields, a long text's included. */
export const SEND_KEY = bind("Enter", { mod: true });

/**
 * The one handler of the send key (final review I11), heard by a form or a page's region: it
 * presses the send button, the element `buttonId` when given, else the form's own submit, so a
 * disabled one sends nothing and a send already out is not sent twice; the event goes no further,
 * so a form around a dialog's does not send too.
 */
export const onSendKey =
  (buttonId?: string) =>
  (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (buttonId) {
      document.getElementById(buttonId)?.click();
      return;
    }
    const form = event.currentTarget instanceof HTMLFormElement ? event.currentTarget : null;
    form?.requestSubmit();
  };

/** The send key, as a desktop shows it beside its button. */
export const SendKeyHint = ({ className }: { className?: string }) => (
  <Kbd aria-hidden className={className}>
    {SEND_KEY.display}
  </Kbd>
);
