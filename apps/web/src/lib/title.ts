import { useEffect, useRef } from "react";

/** The title with no page to name it, as the server renders the document. */
const FALLBACK = "OfRecord";

/**
 * The document title, as Linear resolves one for each route: the page's own name, its last crumb,
 * unless the page names itself better (`title`: "Case 9 Pinecrest Furniture", "Inbox (24)",
 * "Members"); a container's page, two crumbs, names both, as Linear names a team's page
 * ("Purchasing › Cases"). No product name follows, as in Linear.
 */
export function pageTitle(crumbs: readonly { label: string }[], title?: string): string {
  if (title) return title;
  const [first, second] = crumbs;
  if (crumbs.length === 2 && first && second) return crumbPath(first.label, second.label);
  return crumbs.at(-1)?.label ?? FALLBACK;
}

/** A place within another, as Linear writes a team's page: "Purchasing › Cases". */
export const crumbPath = (...parts: string[]) => parts.join(" › ");

/** The Inbox's title, with how many of its groups are unread, as Linear's "Inbox (3)", 99+ past 99. */
export const inboxTitle = (unread: number | undefined) =>
  unread ? `Inbox (${unread > 99 ? "99+" : unread})` : "Inbox";

/**
 * The titles of the pages shown, the latest last. A page that arrives can mount before the one it
 * replaces leaves, so a page leaving hands the title to the one still shown, never back to an
 * older one.
 */
const shown: { title: string }[] = [];
const show = () => {
  document.title = shown.at(-1)?.title ?? FALLBACK;
};

/**
 * Sets the document's title while the page that names it is shown. A title that changes, as the
 * Inbox's count does, changes in its place, so a page leaving never takes the title back.
 */
export function useDocumentTitle(title: string) {
  const entry = useRef({ title });
  useEffect(() => {
    const mine = entry.current;
    shown.push(mine);
    show();
    return () => {
      shown.splice(shown.indexOf(mine), 1);
      show();
    };
  }, []);
  useEffect(() => {
    entry.current.title = title;
    show();
  }, [title]);
}

/** The shell's one polite live region that says which page a navigation arrived at. */
export const ROUTE_ANNOUNCER = "route-announcer";
const ANNOUNCE_MS = 100;
let announcing: ReturnType<typeof setTimeout> | undefined;

/**
 * Says the new page's title to assistive technology, as Linear's `announceNavigation` does, once
 * the page has drawn and set it. Emptied first, so the same title said twice is heard twice.
 */
export function announceArrival() {
  announce(() => document.title);
}

/**
 * Says `words` politely in the shell's live region, for a change that shows no toast: a button
 * whose name flips, Follow to Unfollow (review N3).
 */
export function announce(words: string | (() => string)) {
  const region = document.getElementById(ROUTE_ANNOUNCER);
  if (!region) return;
  region.textContent = "";
  // After the new page's effects, which set the title, have run; a later one replaces it.
  clearTimeout(announcing);
  announcing = setTimeout(() => {
    region.textContent = typeof words === "string" ? words : words();
  }, ANNOUNCE_MS);
}
