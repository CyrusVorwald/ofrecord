import { useEffect, useState } from "react";
import { onScreen } from "@/lib/actions";

/** The open document's name, which takes focus when the document opens. */
export const DOCUMENT_HEADING = "document-heading";

/**
 * Puts focus on `intended` if it is shown, else on the open document's name if a document is open,
 * else on the page's content, so focus never falls to the page's body.
 */
export function focusShown(intended: HTMLElement | null | undefined) {
  const shown = [
    intended,
    document.getElementById(DOCUMENT_HEADING),
    document.getElementById("main"),
  ];
  shown.find(onScreen)?.focus();
}

/** The names a page opens on when a link leaves focus on the body: a requirement's, an editor's, a record's. */
const LANDINGS = ["requirement-heading", "editor-heading", "record-heading"];

/**
 * After a navigation that left focus on the page's body, or, to `another` page, in a menu or the
 * phone's sheet as it closes on the link followed: puts it on the name the page opens on, else on
 * its content. One that sets the search alone returns focus to its control as it closes.
 */
export function focusArrival(another: boolean) {
  const active = document.activeElement;
  if (active !== document.body && !(another && active?.closest("[data-ending-style]"))) return;
  focusShown(LANDINGS.map((id) => document.getElementById(id)).find(Boolean));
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

/**
 * Keeps focus on the element a write settled on, by its id, for `ms` after: a row the client store
 * draws anew as the write's own change arrives takes focus back each time it is shown again, while
 * focus has fallen to the page's body.
 */
export function useFocusKept(ms = 2000) {
  const [kept, setKept] = useState<{ id: string; until: number } | null>(null);
  useEffect(() => {
    if (!kept) return;
    if (Date.now() > kept.until) return setKept(null);
    const target = document.getElementById(kept.id);
    const lost = document.activeElement === document.body || document.activeElement === null;
    if (target && lost && onScreen(target)) target.focus();
  });
  return (id: string) => setKept({ id, until: Date.now() + ms });
}
