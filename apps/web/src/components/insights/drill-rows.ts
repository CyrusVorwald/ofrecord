import { allOf, type QueryFilter } from "@ofrecord/schemas/query";
import { apiFetch } from "@/lib/api";
import {
  type CasesSearch,
  finishedFilter,
  type ListDisplay,
  listFilter,
  treeOf,
} from "@/lib/case-list";
import { type Insight, searchCondition, withListCases } from "@/lib/insights";
import { keys } from "@/lib/keys";

// The read of a drilled mark's first rows from its subject's list (R2-20), in the Insights
// chunk alone, since only the pane beside the case list reads them.

/** A row behind a mark as the pane lists it: its case, and its hours for a duration. */
export interface DrillRow {
  id: string;
  case_id: string;
  case_number: number;
  case_title: string;
  value: number | null;
}

/** How many rows a drill lists in the pane; the list it opens holds them all. */
export const DRILL_SHOWN = 50;

/** The read of a mark's first rows from its subject's list, for an answer cut at 2,000 rows. */
export interface DrillRowsQuery {
  queryKey: readonly unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<Omit<DrillRow, "value">[]>;
}

/** Reads a mark's rows from its subject's list, by the subject, the mark's drill, and the answer's instant. */
export type RowsOf = (
  subject: Insight["subject"],
  drill: QueryFilter,
  asOf: string,
) => DrillRowsQuery;

/**
 * The list's cases as a filter of the case query, as the reading counts them: its filter, the
 * finished cases its display keeps, and its search, which a decisions or steps list reads as
 * `case matches` (R2-20 review, S2).
 */
export const casesTree = (search: CasesSearch, display: ListDisplay): QueryFilter =>
  allOf(treeOf(search), finishedFilter(display.finished), searchCondition(search.q));

/**
 * A mark's first rows from its subject's list at the reading's instant (Linear: "a server query for
 * server-backed views"): `list-cases` with the list's filter and the drill joined by AND, or the
 * decisions or steps on the list's cases that the drill keeps.
 */
export function drillRows(projectId: string, search: CasesSearch, display: ListDisplay): RowsOf {
  return (subject, drill, asOf) => {
    if (subject === "cases") {
      const list = listFilter(projectId, { ...search, drill: undefined }, display);
      // `listFilter` sets a tree, never the text an address carries.
      const tree = list.filter as QueryFilter | undefined;
      const input = { ...list, filter: allOf(tree, drill), as_of: asOf, limit: DRILL_SHOWN };
      return {
        queryKey: keys.drillRows(projectId, "list-cases", input),
        queryFn: async ({ signal }) =>
          (await apiFetch("list-cases", input, { signal })).items.map((c) => ({
            id: c.id,
            case_id: c.id,
            case_number: c.number,
            case_title: c.title,
          })),
      };
    }
    const operation = subject === "decisions" ? "list-decisions" : "list-requirements";
    const input = {
      project_id: projectId,
      filter: withListCases(casesTree(search, display), drill),
      as_of: asOf,
      limit: DRILL_SHOWN,
    };
    return {
      queryKey: keys.drillRows(projectId, operation, input),
      queryFn: async ({ signal }) =>
        (subject === "decisions"
          ? await apiFetch("list-decisions", input, { signal })
          : await apiFetch("list-requirements", input, { signal })
        ).items,
    };
  };
}
