import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";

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
 * A search (`q`) as every page reads it from its address: text, or a number the router parsed from
 * one (`?q=1042`, a case number), trimmed; left out when blank or longer than a search may be.
 */
export const searchText = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const trimmed = text.trim();
  return trimmed && trimmed.length <= SEARCH_QUERY_MAX ? trimmed : undefined;
};
