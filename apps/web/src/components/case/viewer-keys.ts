import { bind } from "@/lib/actions";

// The document viewer's keys, one binding each: the viewer's actions list them, and the tips of
// its controls and of the PDF viewer's show them and name them on the control. A `local` key is
// heard by the viewer itself, so the page lists it and never presses it.

/** Escape closes the document from anywhere on the page. */
export const CLOSE_KEY = bind("Escape");
/** "/" finds in the document's pages. */
export const SEARCH_KEY = bind("/", { local: true });
/** "+" zooms in; "=" does too, the key "+" shares on most layouts. */
export const ZOOM_IN_KEY = bind("+", { local: true });
/** "-" zooms out. */
export const ZOOM_OUT_KEY = bind("-", { local: true });
/** K opens the document before, among those the decision cites. */
export const PREVIOUS_KEY = bind("k", { local: true });
/** J opens the document after. */
export const NEXT_KEY = bind("j", { local: true });
