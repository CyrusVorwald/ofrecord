import type { CaseViewDefinition, ViewRow } from "@ofrecord/schemas";
import { caseGroups, caseSorts, caseStates, sortDirections } from "@ofrecord/schemas/lists";
import type { Input } from "./api";
import { processes } from "./tables";

// The case list's state in the URL, and the Views that save it (docs/client-architecture.md).

/**
 * The list as the URL holds it, in `list-cases`'s own names; a value left out is the default: no
 * filter, last changed first, no grouping, 50 a page. `view` names the View it came from. A
 * saved View's stage, requirement, milestone, and start dates, which no control sets, travel to
 * the server as they are.
 */
export interface CasesSearch {
  view?: string;
  process_id?: string;
  final_state?: (typeof caseStates)[number];
  /** `me`, or an Actor's id. */
  assignee_actor_id?: string;
  overdue?: boolean;
  q?: string;
  stage_id?: string;
  requirement_id?: string;
  milestone_id?: string;
  started_from?: string;
  started_until?: string;
  sort?: (typeof caseSorts)[number];
  direction?: (typeof sortDirections)[number];
  group?: (typeof caseGroups)[number];
  limit?: number;
}

/** The filters a control sets. */
export const filterKeys = ["process_id", "final_state", "assignee_actor_id", "overdue"] as const;
/** The filters only a saved View carries. */
export const savedOnlyKeys = [
  "stage_id",
  "requirement_id",
  "milestone_id",
  "started_from",
  "started_until",
] as const;
/** What a View saves: every filter, the order, and the grouping; never the search. */
const viewKeys = [...filterKeys, ...savedOnlyKeys, "sort", "direction", "group"] as const;

/** How long a search waits after the last key before it is read. */
export const SEARCH_MS = 250;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE = 50;

const text = (value: unknown, max = 100) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
const oneOf = <T>(value: unknown, allowed: readonly T[]) =>
  allowed.includes(value as T) ? (value as T) : undefined;
const instant = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
  !Number.isNaN(Date.parse(value))
    ? value
    : undefined;
const id = (value: unknown) => (typeof value === "string" && uuid.test(value) ? value : undefined);

/**
 * Reads the list's search, each field falling back to its absence when it cannot be read, and
 * leaving out a value that is the default.
 */
export function validateCasesSearch(search: Record<string, unknown>): CasesSearch {
  const limit = search.limit;
  const fields: { [K in keyof CasesSearch]-?: CasesSearch[K] | undefined } = {
    view: text(search.view),
    process_id: id(search.process_id),
    final_state: oneOf(search.final_state, caseStates),
    assignee_actor_id: search.assignee_actor_id === "me" ? "me" : id(search.assignee_actor_id),
    overdue: typeof search.overdue === "boolean" ? search.overdue : undefined,
    q: text(typeof search.q === "number" ? String(search.q) : search.q),
    stage_id: text(search.stage_id),
    requirement_id: text(search.requirement_id),
    milestone_id: text(search.milestone_id),
    started_from: instant(search.started_from),
    started_until: instant(search.started_until),
    sort: oneOf(
      search.sort,
      caseSorts.filter((s) => s !== "updated"),
    ),
    direction: oneOf(
      search.direction,
      sortDirections.filter((d) => d !== "desc"),
    ),
    group: oneOf(
      search.group,
      caseGroups.filter((g) => g !== "none"),
    ),
    limit:
      typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit < PAGE
        ? limit
        : undefined,
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as CasesSearch;
}

export const hasFilters = (search: CasesSearch) =>
  [...filterKeys, ...savedOnlyKeys].some((key) => search[key] !== undefined);

/** The list without its filters, keeping the View it came from, the search, and the display. */
export function withoutFilters(search: CasesSearch): CasesSearch {
  const { view, q, sort, direction, group, limit } = search;
  return validateCasesSearch({ view, q, sort, direction, group, limit });
}

/** Whether two searches hold the same View: the same filters, order, and grouping. */
export const sameList = (a: CasesSearch, b: CasesSearch) =>
  viewKeys.every((key) => a[key] === b[key]);

/** A search as `list-cases` reads it, where "Case 4", "case 4", and "#4" are the number 4. */
export const caseQuery = (q: string) => q.trim().replace(/^(?:case\s*|#\s*)(\d+)$/i, "$1");

/** `list-cases`'s input: the search as it is, with the defaults it leaves out. */
export function listInput(
  projectId: string,
  search: CasesSearch,
): Omit<Input<"list-cases">, "cursor"> {
  const { view: _view, sort, direction, group, limit, q, ...filters } = search;
  return {
    project_id: projectId,
    ...filters,
    ...(q ? { q: caseQuery(q) } : {}),
    sort: sort ?? "updated",
    direction: direction ?? "desc",
    group: group ?? "none",
    limit: limit ?? PAGE,
  };
}

/** The columns a View's definition must name; the row shows a fixed set, so every View saves these. */
const columns: CaseViewDefinition["columns"] = [
  "number",
  "title",
  "process",
  "stage",
  "open",
  "waiting",
  "due",
  "updated",
  "state",
];

/** What a View saves of the list: its Process, and the rest as its definition. */
export function viewOf(search: CasesSearch) {
  const { process_id, overdue, sort, direction, group } = search;
  const filters: CaseViewDefinition["filters"] = {};
  for (const key of ["final_state", "assignee_actor_id", ...savedOnlyKeys] as const) {
    if (search[key] !== undefined) Object.assign(filters, { [key]: search[key] });
  }
  if (overdue !== undefined) filters.overdue = overdue;
  return {
    process_id: process_id ?? null,
    definition: {
      filters,
      sort: sort ?? "updated",
      direction: direction ?? "desc",
      group: group ?? "none",
      columns,
    } satisfies CaseViewDefinition,
  };
}

/** A saved View's list as the URL holds it; the columns it names are not read. */
export function searchOf(view: Pick<ViewRow, "process_id" | "definition">): CasesSearch {
  const { filters, sort, direction, group } = view.definition;
  return validateCasesSearch({ ...filters, process_id: view.process_id, sort, direction, group });
}

/** The Views every list has, as code; the sidebar opens the first. */
export const builtInViews: { id: string; name: string; search: CasesSearch }[] = [
  { id: "active", name: "Active", search: { final_state: "active" } },
  { id: "mine", name: "Waiting on me", search: { assignee_actor_id: "me", final_state: "active" } },
  { id: "overdue", name: "Overdue", search: { overdue: true, final_state: "active" } },
  { id: "all", name: "All", search: {} },
];

/** The View a list came from, built in or saved; one the list no longer knows reads as All. */
export function viewFrom(
  search: CasesSearch,
  saved: ViewRow[],
): { id: string; name: string; search: CasesSearch; row?: ViewRow } {
  const row = saved.find((v) => v.id === search.view);
  if (row) return { id: row.id, name: row.name, search: searchOf(row), row };
  return (
    builtInViews.find((v) => v.id === (search.view ?? "all")) ??
    (builtInViews.at(-1) as (typeof builtInViews)[number])
  );
}

/** The search that opens a View: its list, named by its id, except All, the address with nothing. */
export const openView = (id: string, search: CasesSearch): CasesSearch =>
  id === "all" ? search : { view: id, ...search };

/** Where the sidebar and a case's page open the list: the first View, Active. */
export const firstView: CasesSearch = { view: "active", final_state: "active" };

/** The list's order in words, as the display menu says it. */
export const orders = [
  { sort: "updated", direction: "desc", words: "Last changed first" },
  { sort: "updated", direction: "asc", words: "Longest unchanged first" },
  { sort: "created", direction: "desc", words: "Started, newest first" },
  { sort: "created", direction: "asc", words: "Started, oldest first" },
] as const;
export const orderOf = (search: CasesSearch) =>
  orders.find(
    (o) => o.sort === (search.sort ?? "updated") && o.direction === (search.direction ?? "desc"),
  ) ?? orders[0];

export const processList = (projectId: string) =>
  processes.listOptions({ project_id: projectId, limit: 200 });
