import { useEffect, useState } from "react";

/** The open document's name, which takes focus when the document opens. */
export const DOCUMENT_HEADING = "document-heading";

/**
 * Puts focus on `intended` if it is shown, else on the open document's name if a document is open,
 * else on the page's content, so focus never falls to the page's body.
 */
export function focusShown(intended: HTMLElement | null | undefined) {
  const target = [
    intended,
    document.getElementById(DOCUMENT_HEADING),
    document.getElementById("main"),
  ].find(
    (element) =>
      element?.checkVisibility?.({ visibilityProperty: true }) && !element.closest("[inert]"),
  );
  target?.focus();
}

/** Focuses the element a write or a cancel settled on, by its id, once the page shows it. */
export function useFocusOn() {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const target = id && document.getElementById(id);
    if (!target) return;
    setId(null);
    focusShown(target);
  });
  return setId;
}
