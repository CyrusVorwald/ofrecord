/**
 * The mark on a bar held over a phone's document (the Inbox bar's Done, review S4), which the
 * viewer leaves live as it makes the page behind it inert; spelled once, outside the files whose
 * classes are scanned for bracketed values.
 */
export const OVER_VIEWER = "data-over-viewer";
export const overViewer = () => [...document.querySelectorAll<HTMLElement>(`[${OVER_VIEWER}]`)];
