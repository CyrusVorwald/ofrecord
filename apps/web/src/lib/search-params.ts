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
 * An optional param that names one of `values`, as `optionalString` reads it: any other text is
 * left out, so a page indexes its words by it directly.
 */
export const optionalOneOf = <K extends string, V extends string>(
  search: Record<string, unknown>,
  key: K,
  values: readonly V[],
): { [P in K]?: V } => {
  const value = search[key];
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? ({ [key]: value } as { [P in K]?: V })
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
