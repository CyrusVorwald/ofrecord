import { Kbd } from "@ofrecord/ui/components/kbd";
import { type KeyboardEvent, useCallback } from "react";

/** Apple platforms take Cmd where others take Ctrl. */
export const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** A send button's key, as its `aria-keyshortcuts` names it. */
export const SEND_KEYS = apple ? "Meta+Enter" : "Control+Enter";

/**
 * Cmd or Ctrl with Enter, heard by a form, presses its send button, the element `buttonId`, so a
 * disabled button sends nothing.
 */
export function useSendKeys(buttonId: string) {
  return useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      document.getElementById(buttonId)?.click();
    },
    [buttonId],
  );
}

/** The send key, as a desktop shows it beside its button. */
export const SendKeyHint = ({ className }: { className?: string }) => (
  <Kbd aria-hidden className={className}>
    {apple ? "⌘ Enter" : "Ctrl Enter"}
  </Kbd>
);
