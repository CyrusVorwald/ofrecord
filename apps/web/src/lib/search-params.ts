import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { defaultParseSearch } from "@tanstack/react-router";

/**
 * An optional param of an address, as a route's `validateSearch` reads it: present when it is
 * non-empty text, else left out, so a page never reads an empty one as given.
 */
export const optionalString = <K extends string>(
  search: Record<string, unknown>,
  key: K,
): { [P in K]?: string } => {
  const value = search[key];
  return typeof value === "string" && value !== ""
    ? ({ [key]: value } as { [P in K]?: string })
    : {};
};

/**
 * An address's params as the router reads them, each as JSON, but for the search (`q`), kept as the
 * text written: read as JSON, `?q=1e3` would be the number 1000, `?q=1.50` 1.5, a 20-digit number
 * rounded and `?q=null` dropped. The router writes a `q` that would read as JSON quoted
 * (`?q=%221042%22`), so a quoted one is read back unquoted.
 */
export const parseSearch = (searchStr: string): Record<string, unknown> => {
  const parsed = defaultParseSearch(searchStr);
  const q = new URLSearchParams(searchStr).get("q");
  return q === null ? parsed : { ...parsed, q: unquoted(q) };
};

const unquoted = (text: string): string => {
  if (!text.startsWith('"')) return text;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : text;
  } catch {
    return text;
  }
};

/**
 * A search (`q`) as every page reads it from its address (`parseSearch` keeps it text), trimmed;
 * left out when blank or longer than a search may be.
 */
export const searchText = (value: unknown): string | undefined => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && trimmed.length <= SEARCH_QUERY_MAX ? trimmed : undefined;
};
