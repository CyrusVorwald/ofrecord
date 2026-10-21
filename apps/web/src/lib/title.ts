import { useEffect } from "react";

/**
 * The document title, as Linear resolves one for each route: the page's own name, its last crumb,
 * unless the page names itself better (`title`: "Case 9 Pinecrest Furniture", "Inbox (24)",
 * "Members"); a container's page, two crumbs, names both, as Linear names a team's page
 * ("Purchasing › Cases"). No product name follows, as in Linear.
 */
export function pageTitle(crumbs: readonly { label: string }[], title?: string): string {
  if (title) return title;
  const [first, second] = crumbs;
  if (crumbs.length === 2 && first && second) return within(first.label, second.label);
  return crumbs.at(-1)?.label ?? "OfRecord";
}

/** A place within another, as Linear writes a team's page: "Purchasing › Cases". */
export const within = (...parts: string[]) => parts.join(" › ");

/** The Inbox's title, with how many of its groups are unread, as Linear's "Inbox (3)", 99+ past 99. */
export const inboxTitle = (unread: number | undefined) =>
  unread ? `Inbox (${unread > 99 ? "99+" : unread})` : "Inbox";

/** Sets the document's title while the page that names it is shown, and puts back the one before. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}

/** The shell's one polite live region that says which page a navigation arrived at. */
export const ROUTE_ANNOUNCER = "route-announcer";
const ANNOUNCE_MS = 100;

/**
 * Says the new page's title to assistive technology, as Linear's `announceNavigation` does, once
 * the page has drawn and set it. Emptied first, so the same title said twice is heard twice.
 */
export function announceArrival() {
  const region = document.getElementById(ROUTE_ANNOUNCER);
  if (!region) return;
  region.textContent = "";
  // After the new page's effects, which set the title, have run.
  setTimeout(() => {
    region.textContent = document.title;
  }, ANNOUNCE_MS);
}
