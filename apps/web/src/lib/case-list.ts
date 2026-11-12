import type { CaseViewDefinition, ViewRow } from "@ofrecord/schemas";
import {
  caseColumns,
  caseGroups,
  caseSorts,
  caseStates,
  type finishedWindows,
  sortDirections,
} from "@ofrecord/schemas/lists";
import {
  allOf,
  type CaseFilterShortcuts,
  isAnd,
  isAttributeKey,
  isCondition,
  isNot,
  isOr,
  QUERY_LIMITS,
  type QueryCondition,
  type QueryFilter,
  queryOperators,
  shortcutConditions,
  splitFlat,
} from "@ofrecord/schemas/query";
import { SLUG_LENGTH_MAX } from "@ofrecord/schemas/slug";
import { isRowId } from "@ofrecord/schemas/uuid";
import { type BuiltinViewId, viewKeyOf as keyOf } from "@ofrecord/schemas/view-keys";
import type { Input } from "./api";
import { readInstant } from "./format";
import { searchText } from "./search-params";

// The case list's state in the URL, and the Views that save it (docs/client-architecture.md).
// The filter is one case query (DECISIONS.md, The case query is one typed filter tree): the
// address carries its simple conditions by their flat names (`final_state=active`) and the rest as
// `filter`, and `treeOf` reads both back as the one tree. How the list is shown is the reader's own
// (`ListDisplay`), over the View's default; an address may carry it to share a link.

/** The flat names an address gives the case query's simple conditions. */
type FlatKeys = Pick<
  CaseFilterShortcuts,
  | "process_id"
  | "final_state"
  | "assignee_actor_id"
  | "waiting_on_role"
  | "overdue"
  | "delivery_failed"
  | "no_one_able"
  | "started_by"
  | "following"
  | "party_record_id"
  | "stage_id"
  | "requirement_id"
  | "milestone_id"
> & { started_from?: string | undefined; started_until?: string | undefined };

/** How a list is shown: its order, groupings, columns, and which finished Cases it keeps. */
export interface ListDisplay {
  sort: (typeof caseSorts)[number];
  sort_attribute?: string | undefined;
  direction: (typeof sortDirections)[number];
  group: (typeof caseGroups)[number];
  group_attribute?: string | undefined;
  sub_group?: (typeof caseGroups)[number] | undefined;
  sub_group_attribute?: string | undefined;
  columns: string[];
  finished: (typeof finishedWindows)[number];
}

/** The display an address may carry to share a link. */
const linkedDisplay = [
  "sort",
  "sort_attribute",
  "direction",
  "group",
  "group_attribute",
  "sub_group",
  "sub_group_attribute",
] as const;
type LinkedDisplay = { [K in (typeof linkedDisplay)[number]]?: ListDisplay[K] | undefined };

/**
 * The list as the URL holds it; a value left out is the default. `view` names the View it came
 * from, `filter` the case query's conditions that have no flat name, `as_of` the instant it is
 * read at.
 */
export interface CasesSearch extends FlatKeys, LinkedDisplay {
  view?: string;
  filter?: QueryFilter;
  as_of?: string;
  q?: string;
  limit?: number;
  /**
   * The Insights pane, open (wave 6): `open` for the reader's own reading, or a reading a link
   * carries (base64url JSON, `lib/insights.ts`), shown without being saved.
   */
  insights?: string;
  /**
   * A bar of Insights pressed (wave 7, RL-11): its condition, the list narrowed to its cases as a
   * chip of its own, named from the condition itself (review S3), which the reading does not read,
   * so the pane keeps every bar; like the search, a View does not save it.
   */
  drill?: QueryCondition | undefined;
}

/** How long a search waits after the last key before it is read. */
export const SEARCH_MS = 250;

const PAGE = 50;

/** The columns a list shows when no one chose: everything but when a Case started. */
export const defaultColumns = caseColumns.filter((c) => c !== "started");

/** The list's own display: last changed first, no grouping, every column but the start, all finished Cases. */
export const listDefaults: ListDisplay = {
  sort: "updated",
  direction: "desc",
  group: "none",
  columns: [...defaultColumns],
  finished: "all",
};

const text = (value: unknown, max = SLUG_LENGTH_MAX) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
const oneOf = <T>(value: unknown, allowed: readonly T[]) =>
  allowed.includes(value as T) ? (value as T) : undefined;
const id = (value: unknown) => (typeof value === "string" && isRowId(value) ? value : undefined);
const attribute = (value: unknown) =>
  typeof value === "string" && isAttributeKey(value) ? value : undefined;

type FlatKey = keyof FlatKeys;
const meOr = (value: unknown) => (value === "me" ? "me" : id(value));
const yes = (value: unknown) => (value === true ? true : undefined);
const yesOrNo = (value: unknown) => (typeof value === "boolean" ? value : undefined);

/**
 * Each flat filter: how an address's value is read, dropped where it cannot be, and whether it is
 * named by a condition chip (`chip`: the stage and the start dates, set from the Filter menu or
 * Insights) or only a saved View carries it (`savedOnly`). The filter bar's controls set the rest,
 * in this order.
 */
const flatFilters = {
  process_id: { read: id },
  final_state: { read: (v: unknown) => oneOf(v, caseStates) },
  assignee_actor_id: { read: meOr },
  waiting_on_role: { read: (v: unknown) => text(v, 200) },
  no_one_able: { read: yes },
  started_by: { read: meOr },
  following: { read: yesOrNo },
  overdue: { read: yesOrNo },
  delivery_failed: { read: yes },
  party_record_id: { read: id },
  stage_id: { read: text, chip: true },
  requirement_id: { read: text, savedOnly: true },
  milestone_id: { read: text, savedOnly: true },
  started_from: { read: readInstant, chip: true },
  started_until: { read: readInstant, chip: true },
} satisfies {
  [K in FlatKey]-?: { read: (value: unknown) => FlatKeys[K]; savedOnly?: true; chip?: true };
};

type SavedOnlyKey = {
  [K in FlatKey]: (typeof flatFilters)[K] extends { savedOnly: true } ? K : never;
}[FlatKey];
type ChipKey = {
  [K in FlatKey]: (typeof flatFilters)[K] extends { chip: true } ? K : never;
}[FlatKey];
/** A flat filter a control sets. */
export type FilterKey = Exclude<FlatKey, SavedOnlyKey | ChipKey>;

const flatKeys = Object.keys(flatFilters) as FlatKey[];
const chipKeys = flatKeys.filter((k): k is ChipKey => "chip" in flatFilters[k]);
/** The flat filters a control sets. */
export const filterKeys = flatKeys.filter(
  (k): k is FilterKey => !("savedOnly" in flatFilters[k] || "chip" in flatFilters[k]),
);
/** The flat filters only a saved View carries, which no control or chip names. */
export const savedOnlyKeys = flatKeys.filter((k) => "savedOnly" in flatFilters[k]);

/**
 * Whether a value has the case query's shape, as far as a browser can judge without the Project's
 * Attributes; the server refuses the rest with its sentence.
 */
export function isFilter(value: unknown, depth = 1): value is QueryFilter {
  if (depth > QUERY_LIMITS.depth || typeof value !== "object" || value === null) return false;
  const f = value as QueryFilter;
  if (isAnd(f)) return Array.isArray(f.and) && f.and.every((x) => isFilter(x, depth + 1));
  if (isOr(f)) return Array.isArray(f.or) && f.or.every((x) => isFilter(x, depth + 1));
  if (isNot(f)) return isFilter(f.not, depth + 1);
  return (
    isCondition(f) &&
    typeof f.field === "string" &&
    (queryOperators as readonly string[]).includes(f.op)
  );
}

/**
 * Whether a value is a drill as a bar makes one (review R2-3): one condition, "is any of" one
 * value, which its chip can name exactly; anything else, a `not`, an `or`, several values, is no
 * drill, so a link cannot make the chip say other than the list.
 */
export function isDrill(value: unknown): value is QueryCondition {
  if (!isFilter(value) || !isCondition(value)) return false;
  const v = (value as QueryCondition).value;
  return (
    (value as QueryCondition).op === "any_of" &&
    Array.isArray(v) &&
    v.length === 1 &&
    typeof v[0] === "string"
  );
}

/**
 * Reads the list's search, each field falling back to its absence when it cannot be read, and
 * leaving out a value that is the default. The result names every key, undefined where absent,
 * because the router merges it over the raw search.
 */
export function validateCasesSearch(search: Record<string, unknown>): CasesSearch {
  const limit = search.limit;
  return {
    view: text(search.view),
    ...Object.fromEntries(flatKeys.map((k) => [k, flatFilters[k].read(search[k])])),
    q: searchText(search.q),
    filter: isFilter(search.filter) ? search.filter : undefined,
    as_of: readInstant(search.as_of),
    insights: text(search.insights, 800),
    drill: isDrill(search.drill) ? search.drill : undefined,
    ...readLinkedDisplay(search),
    limit:
      typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit < PAGE
        ? limit
        : undefined,
  } as CasesSearch;
}

/** The display an address carries, the list's defaults left out. */
function readLinkedDisplay(search: Record<string, unknown>): LinkedDisplay {
  return {
    sort: oneOf(
      search.sort,
      caseSorts.filter((s) => s !== listDefaults.sort),
    ),
    sort_attribute: attribute(search.sort_attribute),
    direction: oneOf(
      search.direction,
      sortDirections.filter((d) => d !== listDefaults.direction),
    ),
    group: oneOf(
      search.group,
      caseGroups.filter((g) => g !== listDefaults.group),
    ),
    group_attribute: attribute(search.group_attribute),
    sub_group: oneOf(search.sub_group, caseGroups),
    sub_group_attribute: attribute(search.sub_group_attribute),
  };
}

/** The flat filters of `keys` a search holds, in `list-cases`'s names, as conditions. */
const conditionsOfKeys = (search: CasesSearch, keys: readonly FlatKey[]) =>
  shortcutConditions(
    Object.fromEntries(
      keys.flatMap((k) => (search[k] === undefined ? [] : [[k, search[k]]])),
    ) as FlatKeys,
  );

/** The one case query a search holds: its flat filters as conditions, and its `filter`. */
export function treeOf(search: CasesSearch): QueryFilter | undefined {
  const parts = [...conditionsOfKeys(search, flatKeys), ...(search.filter ? [search.filter] : [])];
  return parts.length === 0 ? undefined : allOf(...parts);
}

/**
 * Whether a flat name can hold a condition's value, read as the address reads it: a relative or
 * day-only Started cannot (`list-cases` takes the start dates as instants alone), nor can a value a
 * flat filter's reader refuses ("No one" false), nor a name the list has no flat filter for (a
 * record). Every such condition stays a condition, in the address, the list's read and a package.
 */
const flatCanHold = (key: string, value: string | boolean) =>
  key in flatFilters && flatFilters[key as FlatKey].read(value) !== undefined;

/** A search holding `tree` as its filter, carried as flat names where they can hold it. */
export function withTree(search: CasesSearch, tree: QueryFilter | undefined): CasesSearch {
  const { flat, rest } = splitFlat(tree, flatCanHold);
  const kept = Object.fromEntries(
    Object.entries(search).filter(
      ([key]) => key !== "filter" && !(flatKeys as readonly string[]).includes(key),
    ),
  );
  return validateCasesSearch({ ...kept, ...flat, ...(rest ? { filter: rest } : {}) });
}

/**
 * What the condition chips name: the search's `filter`, then the flat filters a chip names (a
 * stage, the start dates) as conditions, so a week of Started joined from Insights comes after the
 * list's own conditions, as a drill's other chips do.
 */
export function chipTreeOf(search: CasesSearch): QueryFilter | undefined {
  const parts = [...(search.filter ? [search.filter] : []), ...conditionsOfKeys(search, chipKeys)];
  return parts.length === 0 ? undefined : allOf(...parts);
}

/**
 * A search whose condition chips hold `tree`, every other flat filter kept, a control's and a saved
 * View's alike, and written back as flat names where it can be (`withTree`).
 */
export function withChipTree(search: CasesSearch, tree: QueryFilter | undefined): CasesSearch {
  const others = flatKeys.filter((k) => !(chipKeys as readonly FlatKey[]).includes(k));
  return withTree(search, allOf(...conditionsOfKeys(search, others), tree));
}

/** A value's JSON with every object's keys in order, as the database's jsonb reorders them. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
};

/** A tree's identity, its top-level conditions in any order. */
const treeKey = (tree: QueryFilter | undefined) =>
  tree === undefined ? "" : JSON.stringify((isAnd(tree) ? tree.and : [tree]).map(canonical).sort());

/** Whether two trees hold the same conditions, their top-level ones in any order. */
export const sameTree = (a: QueryFilter | undefined, b: QueryFilter | undefined) =>
  treeKey(a) === treeKey(b);

/** The list without its filters, keeping the View it came from, the search, the instant, and the display. */
export const withoutFilters = (search: CasesSearch): CasesSearch => withTree(search, undefined);

/**
 * The search typed, over every case, with none of the View's filters: what Show all opens, and
 * whose count less the View's says how many more the search finds outside it (RL-19). None while
 * no search is typed or the View filters nothing.
 */
export function searchEverywhere(
  search: CasesSearch,
  viewSearch: CasesSearch,
): CasesSearch | undefined {
  if (!search.q || treeOf(viewSearch) === undefined) return undefined;
  return { q: search.q, ...(search.as_of ? { as_of: search.as_of } : {}) };
}

/** The longest name a View's draft takes before it is cut at a word. */
const DRAFT_MAX = 60;

/**
 * A View's name drafted from what its filter adds to the View it is saved from, as Linear drafts
 * one from the filter (RL-8): "Waiting on Ada Approver", "Overdue, Vendor contains north", two
 * phrases at most and the rest counted; with none, the search; empty when neither says anything.
 */
export function draftViewName(phrases: readonly string[], q?: string): string {
  const shown = phrases.slice(0, 2).join(", ");
  const more = phrases.length - 2;
  const name = phrases.length
    ? `${shown}${more > 0 ? ` and ${more} more` : ""}`
    : q?.trim()
      ? `Matching “${q.trim()}”`
      : "";
  if (name.length <= DRAFT_MAX) return name;
  const cut = name.slice(0, DRAFT_MAX);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : DRAFT_MAX).trimEnd()}…`;
}

/**
 * What counts the search over every case, as All would list it (review S5, N13): the search, the
 * instant, and the finished cases All's display keeps, and nothing else, so the server reads one
 * row's count and no grouping, columns or order. None while no search is typed or the View
 * filters nothing.
 */
export function outsideInput(
  projectId: string,
  search: CasesSearch,
  viewSearch: CasesSearch,
  finished: ListDisplay["finished"],
): Omit<Input<"list-cases">, "cursor"> | undefined {
  const everywhere = searchEverywhere(search, viewSearch);
  if (!everywhere?.q) return undefined;
  const filter = finishedFilter(finished);
  return {
    project_id: projectId,
    q: caseQuery(everywhere.q),
    ...(everywhere.as_of ? { as_of: everywhere.as_of } : {}),
    ...(filter ? { filter } : {}),
    limit: 1,
  } as Omit<Input<"list-cases">, "cursor">;
}

/** Whether two searches hold the same filter, the View's: display and search aside. */
export const sameList = (a: CasesSearch, b: CasesSearch) =>
  treeKey(treeOf(a)) === treeKey(treeOf(b));

/** A search as `list-cases` reads it, where "Case 4", "case 4", and "#4" are the number 4. */
export const caseQuery = (q: string) => q.trim().replace(/^(?:case\s*|#\s*)(\d+)$/i, "$1");

/**
 * The finished Cases a display keeps, as a condition joined to the list's filter: all of them, the
 * active ones and those finished lately, or the active alone.
 */
export function finishedFilter(finished: ListDisplay["finished"]): QueryFilter | undefined {
  const active: QueryFilter = { field: "state", op: "any_of", value: ["active"] };
  if (finished === "all") return undefined;
  if (finished === "none") return active;
  const since = finished === "past_week" ? "-P7D" : "-P1M";
  return { or: [active, { field: "finished", op: "after", value: since }] };
}

/** The display's keys `list-cases` reads, those not given left out. */
const displayInput = (display: ListDisplay) =>
  Object.fromEntries(
    linkedDisplay.flatMap((key) => (display[key] === undefined ? [] : [[key, display[key]]])),
  );

/** The filter half of `list-cases`' input, which `count-case-values` takes too. */
type ListFilter = Omit<Input<"count-case-values">, "field" | "values">;

/**
 * The list's filter as `list-cases` and `count-case-values` both read it: the flat filters, the rest
 * of the tree with the finished Cases the display keeps and a bar's drill, the search, and the
 * instant; never its order, groups, columns, or page.
 */
export function listFilter(
  projectId: string,
  search: CasesSearch,
  display: ListDisplay = displayOf(search),
): ListFilter {
  const { flat, rest } = splitFlat(treeOf(search), flatCanHold);
  const filter = allOf(
    ...[rest, finishedFilter(display.finished), search.drill].filter((f) => f !== undefined),
  );
  return {
    project_id: projectId,
    // splitFlat's values are the flat filters' own, read loosely from the tree.
    ...(flat as Omit<ListFilter, "project_id">),
    ...(isAnd(filter) && filter.and.length === 0 ? {} : { filter }),
    ...(search.q ? { q: caseQuery(search.q) } : {}),
    ...(search.as_of ? { as_of: search.as_of } : {}),
  };
}

/** `list-cases`'s input: the list's filter and the display, with the defaults it leaves out. */
export function listInput(
  projectId: string,
  search: CasesSearch,
  display: ListDisplay = displayOf(search),
): Omit<Input<"list-cases">, "cursor"> {
  const columns = display.columns.filter(isAttributeKey);
  return {
    ...listFilter(projectId, search, display),
    ...displayInput(display),
    ...(columns.length ? { columns } : {}),
    limit: search.limit ?? PAGE,
  };
}

/** The list's filter and search as a package of these cases takes them, while any is in force. */
export function packageFilter(
  search: CasesSearch,
): Input<"generate-cases-audit-package">["filter"] {
  const { flat, rest } = splitFlat(treeOf(search), flatCanHold);
  const q = search.q ? caseQuery(search.q) : undefined;
  // A bar's drill narrows the package as it narrows the list.
  const tree = rest && search.drill ? allOf(rest, search.drill) : (rest ?? search.drill);
  const given = { ...flat, ...(tree ? { filter: tree } : {}), ...(q ? { q } : {}) };
  return Object.keys(given).length
    ? (given as Input<"generate-cases-audit-package">["filter"])
    : undefined;
}

/** The display a link carries over `base`: what the address names replaces the base's. */
export function displayOf(search: CasesSearch, base: ListDisplay = listDefaults): ListDisplay {
  const linked = Object.fromEntries(
    linkedDisplay.flatMap((key) => (search[key] === undefined ? [] : [[key, search[key]]])),
  );
  return { ...base, ...linked };
}

/** A View's own display for everyone, over the list's defaults. */
export function viewDisplay(view: View): ListDisplay {
  const d = view.row?.definition;
  if (!d) return listDefaults;
  return {
    ...listDefaults,
    ...Object.fromEntries(
      Object.entries(d).filter(([k, v]) => k !== "filters" && k !== "filter" && v !== undefined),
    ),
  } as ListDisplay;
}

/** What a View saves of the list: its Process, and the rest as its definition. */
export function viewOf(search: CasesSearch, display: ListDisplay = displayOf(search)) {
  const tree = treeOf(search);
  const { flat, rest } = splitFlat(tree);
  const { process_id, ...others } = flat;
  const filter = allOf(...shortcutConditions(others as FlatKeys), ...(rest ? [rest] : []));
  return {
    process_id: (process_id as string | undefined) ?? null,
    definition: {
      ...(isAnd(filter) && filter.and.length === 0 ? {} : { filter }),
      ...display,
    } satisfies CaseViewDefinition,
  };
}

/** A saved View's list as the URL holds it: its filter, the display left to the reader. */
export function searchOf(view: Pick<ViewRow, "process_id" | "definition">): CasesSearch {
  const base = view.process_id ? { process_id: view.process_id } : {};
  return withTree(
    validateCasesSearch(base),
    treeOf({ ...base, ...(view.definition.filter ? { filter: view.definition.filter } : {}) }),
  );
}

export type View = { id: string; name: string; search: CasesSearch; row?: ViewRow };
/** A built-in View, one of the closed list a view key names (`builtinViewIds`). */
type BuiltInView = View & { id: BuiltinViewId };
export const all: BuiltInView = { id: "all", name: "All", search: {} };

/** The built-in Views shown only while a Project holds a case they list (`useShownBuiltInViews`). */
export const DELIVERY_FAILED_VIEW = "delivery-failed";
export const NO_ONE_VIEW = "no-one";
export const STARTED_VIEW = "started";
export const FOLLOWING_VIEW = "following";
export const gatedViews: readonly string[] = [
  STARTED_VIEW,
  FOLLOWING_VIEW,
  NO_ONE_VIEW,
  DELIVERY_FAILED_VIEW,
];

/** The Views every list has, as code; the sidebar opens the first. */
export const builtInViews: BuiltInView[] = [
  { id: "active", name: "Active", search: { final_state: "active" } },
  { id: "mine", name: "Waiting on me", search: { assignee_actor_id: "me", final_state: "active" } },
  // Linear's My issues, Created and Subscribed (CMP-1): what the reader started, and follows.
  { id: STARTED_VIEW, name: "Started by me", search: { started_by: "me" } },
  { id: FOLLOWING_VIEW, name: "Following", search: { following: true, final_state: "active" } },
  { id: "overdue", name: "Overdue", search: { overdue: true, final_state: "active" } },
  // A requirement no one is able to act on, which a Project admin fixes (CL-1).
  { id: NO_ONE_VIEW, name: "No one can act", search: { no_one_able: true, final_state: "active" } },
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
 * The key a reader's own display of a View is kept by: a saved View's id, or a built-in one's name.
 * A View without its row is a built-in one, as `viewFrom` makes it.
 */
export const viewKeyOf = (view: View) =>
  view.row ? keyOf("view", view.id) : keyOf("builtin", view.id as BuiltinViewId);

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
    [STARTED_VIEW]: `You have not started a case in ${project}`,
    [FOLLOWING_VIEW]: `You follow no active case in ${project}`,
    overdue: `No active case in ${project} is overdue`,
    [NO_ONE_VIEW]: `Every open step in ${project} has someone who can act`,
    [DELIVERY_FAILED_VIEW]: `Every notice in ${project} reached its person`,
  };
  const title = view.row ? "No cases match this view" : inProject[view.id];
  return title ? { kind: "view", title } : { kind: "none", title: "No cases yet" };
}

/**
 * A link that names a View and nothing of its filter, as `?view=mine` written by hand or shared:
 * the View's own list, keeping the link's search, instant, and display; null when the link says
 * more, or names All (CL-7). Read only on arriving, so a reader's own removal of each filter stays.
 */
export function bareViewLink(search: CasesSearch, views: ViewRow[]): CasesSearch | null {
  if (!search.view || search.view === "all" || search.filter !== undefined) return null;
  if (flatKeys.some((key) => search[key] !== undefined)) return null;
  const view = viewFrom(search, views);
  if (view.id === "all" || treeOf(view.search) === undefined) return null;
  // The link's own search, instant and display, and the View's filter, neither's empty keys
  // (`validateCasesSearch` names every key) taking the other's value.
  const defined = (of: CasesSearch) =>
    Object.fromEntries(Object.entries(of).filter(([, v]) => v !== undefined)) as CasesSearch;
  return { ...search, ...defined(openView(view.id, view.search)) };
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
  { sort: "due", direction: "asc", words: "Due soonest first" },
  { sort: "waiting", direction: "asc", words: "Waiting longest first" },
] as const;

/** The order a display names, in words; an Attribute's by its name, the direction said plainly. */
export function orderWords(display: ListDisplay, attributeName?: (key: string) => string) {
  if (display.sort === "attribute") {
    const name = (display.sort_attribute && attributeName?.(display.sort_attribute)) ?? "Attribute";
    return `${name}, ${display.direction === "asc" ? "lowest first" : "highest first"}`;
  }
  return (
    orders.find((o) => o.sort === display.sort && o.direction === display.direction)?.words ??
    orders[0].words
  );
}
