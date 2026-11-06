import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { isFilter } from "@/lib/case-list";

/**
 * A records list as its address says (records-lists E-8, as the case list keeps its own,
 * docs/client-architecture.md): the View shown (`view`, a saved View's id; none for All), the
 * search (`q`), and the filter shown where it is not the View's own (`filter`; `{ and: [] }` for
 * none over a View that filters), so a reload, a link, and Back show the same list.
 */
export interface ObjectSearch {
  view?: string | undefined;
  q?: string | undefined;
  filter?: QueryFilter | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An object page's address read: what it does not hold is left out. */
export const validateObjectSearch = (search: Record<string, unknown>): ObjectSearch => ({
  ...(typeof search.view === "string" && UUID.test(search.view) ? { view: search.view } : {}),
  ...(typeof search.q === "string" && search.q.trim() && search.q.length <= SEARCH_QUERY_MAX
    ? { q: search.q }
    : {}),
  ...(isFilter(search.filter) ? { filter: search.filter } : {}),
});

/** No filter at all: an empty group, which the address keeps over a View that filters. */
const NONE: QueryFilter = { and: [] };
const isNone = (f: QueryFilter) => "and" in f && f.and.length === 0;
const same = (a: QueryFilter | undefined, b: QueryFilter | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The filter a list shows: the address's, else the View's own (`own`); none for an empty group. */
export const shownFilter = (
  filter: QueryFilter | undefined,
  own: QueryFilter | undefined,
): QueryFilter | undefined => (filter === undefined ? own : isNone(filter) ? undefined : filter);

/**
 * The address of the list showing View `viewId` with `filter`, the search kept: the filter left
 * out while it is the View's own (`own`), so a View's link stays bare.
 */
export const addressOf = (
  search: ObjectSearch,
  shown: { viewId: string | null; filter: QueryFilter | undefined },
  own: QueryFilter | undefined,
): ObjectSearch => ({
  ...(shown.viewId ? { view: shown.viewId } : {}),
  ...(search.q ? { q: search.q } : {}),
  ...(same(shown.filter, own) ? {} : { filter: shown.filter ?? NONE }),
});
