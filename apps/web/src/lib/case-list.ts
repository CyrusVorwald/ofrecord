import type { CaseViewDefinition, ViewRow } from "@ofrecord/schemas";
import { caseGroups, caseSorts, caseStates, sortDirections } from "@ofrecord/schemas/lists";
import { MAX_SLUG_LENGTH } from "@ofrecord/schemas/slug";
import type { Input } from "./api";
import { readInstant } from "./format";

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
  /** Active cases where a notice did not reach its person and that is not yet sorted out. */
  delivery_failed?: boolean;
  /** A Party's cases: those about it or holding it in a current value. */
  party_record_id?: string;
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
export const filterKeys = [
  "process_id",
  "final_state",
  "assignee_actor_id",
  "overdue",
  "delivery_failed",
  "party_record_id",
] as const;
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

/** `rowId` in packages/schemas/src/inputs.ts, written out since zod stays out of the client. */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAGE = 50;
/** The list's own order, last changed first; it differs from list-cases's (created, asc), so the list always sends it. */
const listDefaults = { sort: "updated", direction: "desc", group: "none" } as const;

const text = (value: unknown, max = MAX_SLUG_LENGTH) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
const oneOf = <T>(value: unknown, allowed: readonly T[]) =>
  allowed.includes(value as T) ? (value as T) : undefined;
const id = (value: unknown) => (typeof value === "string" && uuid.test(value) ? value : undefined);

/**
 * Reads the list's search, each field falling back to its absence when it cannot be read, and
 * leaving out a value that is the default. The result names every key, undefined where absent,
 * because the router merges it over the raw search.
 */
export function validateCasesSearch(search: Record<string, unknown>): CasesSearch {
  const limit = search.limit;
  return {
    view: text(search.view),
    process_id: id(search.process_id),
    final_state: oneOf(search.final_state, caseStates),
    assignee_actor_id: search.assignee_actor_id === "me" ? "me" : id(search.assignee_actor_id),
    overdue: typeof search.overdue === "boolean" ? search.overdue : undefined,
    delivery_failed: search.delivery_failed === true ? true : undefined,
    party_record_id: id(search.party_record_id),
    q: text(typeof search.q === "number" ? String(search.q) : search.q),
    stage_id: text(search.stage_id),
    requirement_id: text(search.requirement_id),
    milestone_id: text(search.milestone_id),
    started_from: readInstant(search.started_from),
    started_until: readInstant(search.started_until),
    sort: oneOf(
      search.sort,
      caseSorts.filter((s) => s !== listDefaults.sort),
    ),
    direction: oneOf(
      search.direction,
      sortDirections.filter((d) => d !== listDefaults.direction),
    ),
    group: oneOf(
      search.group,
      caseGroups.filter((g) => g !== listDefaults.group),
    ),
    limit:
      typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit < PAGE
        ? limit
        : undefined,
  } as CasesSearch;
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
const caseQuery = (q: string) => q.trim().replace(/^(?:case\s*|#\s*)(\d+)$/i, "$1");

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
    sort: sort ?? listDefaults.sort,
    direction: direction ?? listDefaults.direction,
    group: group ?? listDefaults.group,
    limit: limit ?? PAGE,
  };
}

/** The list's filters and search as a package of these cases takes them, while any is in force. */
export function packageFilter(
  search: CasesSearch,
): Input<"generate-cases-audit-package">["filter"] {
  const { project_id, sort, direction, group, limit, ...filter } = listInput("", search);
  const given = Object.entries(filter).filter(([, value]) => value !== undefined);
  return given.length ? Object.fromEntries(given) : undefined;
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
  const {
    view: _view,
    q: _q,
    limit: _limit,
    process_id,
    sort,
    direction,
    group,
    ...filters
  } = search;
  return {
    process_id: process_id ?? null,
    definition: {
      filters,
      sort: sort ?? listDefaults.sort,
      direction: direction ?? listDefaults.direction,
      group: group ?? listDefaults.group,
      columns,
    } satisfies CaseViewDefinition,
  };
}

/** A saved View's list as the URL holds it; the columns it names are not read. */
export function searchOf(view: Pick<ViewRow, "process_id" | "definition">): CasesSearch {
  const { filters, sort, direction, group } = view.definition;
  return validateCasesSearch({ ...filters, process_id: view.process_id, sort, direction, group });
}

export type View = { id: string; name: string; search: CasesSearch; row?: ViewRow };
const all: View = { id: "all", name: "All", search: {} };

/** The built-in View shown only while a Project holds a case it lists (`useShownBuiltInViews`). */
export const DELIVERY_FAILED_VIEW = "delivery-failed";

/** The Views every list has, as code; the sidebar opens the first. */
export const builtInViews: View[] = [
  { id: "active", name: "Active", search: { final_state: "active" } },
  { id: "mine", name: "Waiting on me", search: { assignee_actor_id: "me", final_state: "active" } },
  { id: "overdue", name: "Overdue", search: { overdue: true, final_state: "active" } },
  // DocuSign's Failed Delivery report: a notice bounced, was blocked, was marked as spam, or its
  // link was not opened by its deadline, and no one has sorted it out yet.
  {
    id: DELIVERY_FAILED_VIEW,
    name: "Delivery failed",
    search: { delivery_failed: true, final_state: "active" },
  },
  all,
];

/** The View a list came from, built in or saved; one the list no longer knows reads as All. */
export function viewFrom(search: CasesSearch, saved: ViewRow[]): View {
  const row = saved.find((v) => v.id === search.view);
  if (row) return { id: row.id, name: row.name, search: searchOf(row), row };
  return builtInViews.find((v) => v.id === (search.view ?? "all")) ?? all;
}

/**
 * Why an empty list is empty, and its title: the search, filters changed from the View, the View
 * itself, or no cases at all.
 */
export function emptyTitle(
  search: CasesSearch,
  view: View,
  project: string,
): { kind: "search" | "filters" | "view" | "none"; title: string } {
  if (search.q) return { kind: "search", title: "No cases match this search" };
  if (!sameList(search, view.search))
    return { kind: "filters", title: "No cases match these filters" };
  const inProject: Record<string, string | undefined> = {
    active: `No active cases in ${project}`,
    mine: `Nothing in ${project} is waiting on you`,
    overdue: `No active case in ${project} is overdue`,
    [DELIVERY_FAILED_VIEW]: `Every notice in ${project} reached its person`,
  };
  const title = view.row ? "No cases match this view" : inProject[view.id];
  return title ? { kind: "view", title } : { kind: "none", title: "No cases yet" };
}

/** The search that opens a View: its list, named by its id, except All, the address with nothing. */
export const openView = (id: string, { view: _view, ...search }: CasesSearch): CasesSearch =>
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
    (o) =>
      o.sort === (search.sort ?? listDefaults.sort) &&
      o.direction === (search.direction ?? listDefaults.direction),
  ) ?? orders[0];
