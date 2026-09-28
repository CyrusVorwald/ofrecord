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
