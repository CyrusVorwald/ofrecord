import { freshLink, type LinkRead, saveHref } from "./files";

// Files handed to the reader outside a component's download, kept apart from `files.ts`, which
// every case page loads first, so only the pages that save one carry them (the load budget).

/** Saves a file through the signed link `read` answers, outside any component (a toast's Download). */
export const saveFrom = (read: LinkRead) => freshLink(read).then((href) => saveHref(href));

/**
 * Hands the reader a file made in the page, or answered whole by the server, as the browser saves
 * one: a list's or the members' CSV, an Insights table.
 */
export function saveText(name: string, text: string, type = "text/csv") {
  const href = URL.createObjectURL(new Blob([text], { type }));
  saveHref(href, name);
  // Revoked once the download has begun, not in the press's own tick, which Safari and older
  // Firefox cancel it in (review N3).
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}
