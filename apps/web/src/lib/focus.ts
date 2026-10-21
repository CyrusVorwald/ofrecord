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

/** What had focus as the last navigation began: the control that asked for it. */
let navigatedFrom: Element | null = null;

/** Notes what has focus as a navigation begins, before the new page can move or hide it. */
export const noteNavigationStart = () => {
  navigatedFrom = typeof document === "undefined" ? null : document.activeElement;
};

/**
 * The control that asked for the navigation now shown: what had focus as it began, while it is still
 * in the page, else what has focus now. A link the navigation hides (My work's pane hides its file
 * links while a document is open) loses focus before a lazily loaded view mounts, and what focus
 * falls to then is not what opened it.
 */
export const navigationOpener = (): Element | null =>
  navigatedFrom?.isConnected && navigatedFrom !== document.body
    ? navigatedFrom
    : document.activeElement;

/** The names a page opens on when a link leaves focus on the body: a requirement's, an editor's, a record's. */
const LANDINGS = ["requirement-heading", "editor-heading", "record-heading"];

/**
 * After a navigation that left focus on the page's body, or, to `another` page, in a menu or the
 * phone's sheet as it closes on the link followed, or anywhere once a link in the sheet asked for it: puts it on the name the page opens on, else on
 * its content. One that sets the search alone returns focus to its control as it closes. Says
 * whether focus landed on the page's name, which a screen reader then reads.
 */
export function focusArrival(another: boolean): boolean {
  const active = document.activeElement;
  // A link in the phone's sheet: the sheet may have closed, and handed focus back to its toggle,
  // before a slow page arrived.
  const fromSheet = navigatedFrom?.closest('[data-mobile="true"]');
  if (
    active !== document.body &&
    !(another && (active?.closest("[data-ending-style]") || fromSheet))
  )
    return false;
  const name = LANDINGS.map((id) => document.getElementById(id)).find(Boolean);
  focusShown(name);
  return !!name && document.activeElement === name;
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

/** Focus is nowhere in particular: on the page's body or its content, where a page lands. */
const landed = () => {
  const at = document.activeElement;
  return !at || at === document.body || at.id === "main";
};

/**
 * Keeps focus on an element, by its id, for `ms` after: a row the client store draws anew as a
 * write's own change arrives, or a list's row recalled as Back returns to it, takes focus back each
 * time it is shown again while focus has landed nowhere. `find` resolves the id, the document's
 * element by default.
 */
export function useFocusKept(
  ms = 2000,
  find: (id: string) => HTMLElement | null | undefined = (id) => document.getElementById(id),
) {
  const [kept, setKept] = useState<{ id: string; until: number } | null>(null);
  useEffect(() => {
    if (!kept) return;
    if (Date.now() > kept.until) return setKept(null);
    const target = find(kept.id);
    if (target && landed() && onScreen(target)) target.focus({ preventScroll: true });
  });
  return (id: string) => setKept({ id, until: Date.now() + ms });
}

/** How long a decision is kept in view as the parts of its page arrive around it. */
const SETTLING_MS = 2000;
/** What the reader does that ends the keeping: they have taken over. */
const READER_MOVES = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** The keeping under way for each element, which a new one for it stops first. */
const keeping = new WeakMap<HTMLElement, () => void>();

/**
 * Brings `element` into view and keeps it there while `body` changes size, as the later parts of a
 * page arrive above it, for two seconds or until the reader scrolls, types, or presses anywhere;
 * answers a function that stops it sooner. One keeping per element: asking again stops the one
 * before. As Linear's pane lands on the comment a notice is about.
 */
export function keepInView(element: HTMLElement, body: HTMLElement): () => void {
  keeping.get(element)?.();
  const bring = () => element.scrollIntoView?.({ block: "nearest" });
  bring();
  const observer = new ResizeObserver(bring);
  observer.observe(body);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of READER_MOVES) window.removeEventListener(type, stop, true);
    if (keeping.get(element) === stop) keeping.delete(element);
  };
  const timer = setTimeout(stop, SETTLING_MS);
  for (const type of READER_MOVES)
    window.addEventListener(type, stop, { passive: true, capture: true });
  keeping.set(element, stop);
  return stop;
}
