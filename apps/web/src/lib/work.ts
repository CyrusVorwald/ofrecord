import type { AssignmentListItem } from "@ofrecord/schemas";

/** My work's deadline groups, by the server's `overdue` and `due_soon`, as Filter offers them. */
export const deadlines = ["overdue", "soon", "later"] as const;
export type Deadline = (typeof deadlines)[number];
/** How My work orders its rows: by deadline, grouped (the server's), or by how long each has waited. */
export const workOrders = ["deadline", "waiting", "newest"] as const;
export type WorkOrder = (typeof workOrders)[number];

/** My work's filters, as Filter sets them: a deadline group, a requirement by name, a Project. */
export interface WorkFilters {
  due?: Deadline;
  ask?: string;
  project?: string;
}

/**
 * My work's search: the row chosen to show beside the list from 1280 px, by its case and the
 * requirement its assignment is on, both or neither, and the evidence item whose document is open
 * in its pane; the list's filters, and its order when not by deadline.
 */
export interface WorkSearch extends WorkFilters {
  case?: string;
  requirement?: string;
  file?: string;
  order?: Exclude<WorkOrder, "deadline">;
}

/** A change to My work's search: what it names set, what it names undefined unset. */
export type WorkPatch = { [K in keyof WorkSearch]?: WorkSearch[K] | undefined };

const named = (value: unknown): value is string => typeof value === "string" && value !== "";
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  values.includes(value as T);

/** Reads My work's filters and order, each left out when it names nothing it may be. */
function validateList(search: Record<string, unknown>): WorkFilters & Pick<WorkSearch, "order"> {
  const { due, ask, project, order } = search;
  return {
    ...(oneOf(deadlines, due) ? { due } : {}),
    ...(named(ask) ? { ask } : {}),
    ...(named(project) ? { project } : {}),
    ...(order === "waiting" || order === "newest" ? { order } : {}),
  };
}

/**
 * Reads My work's search: a case and a requirement, both named, else nothing chosen; a document
 * open only beside a row chosen; and the list's filters and order.
 */
export function validateWorkSearch(search: Record<string, unknown>): WorkSearch {
  const { case: caseId, requirement, file } = search;
  const list = validateList(search);
  if (!named(caseId) || !named(requirement)) return list;
  return { case: caseId, requirement, ...(named(file) ? { file } : {}), ...list };
}

/** Which of My work's deadline groups `row` falls in. */
export const deadlineOf = (row: Pick<AssignmentListItem, "overdue" | "due_soon">): Deadline => {
  if (row.overdue) return "overdue";
  return row.due_soon ? "soon" : "later";
};

/** Whether any filter is set. */
export const filtered = (search: WorkPatch) =>
  search.due !== undefined || search.ask !== undefined || search.project !== undefined;

/** The rows the filters keep, in the order given. */
export const filterRows = <T extends AssignmentListItem>(rows: T[], search: WorkPatch): T[] =>
  rows.filter(
    (row) =>
      (search.due === undefined || deadlineOf(row) === search.due) &&
      (search.ask === undefined || row.requirement_name === search.ask) &&
      (search.project === undefined || row.project_id === search.project),
  );

/**
 * The rows in `order`: by deadline as the server gives them; else by when each began to wait, the
 * longest waiting first or the newest first.
 */
export function orderRows<T extends Pick<AssignmentListItem, "since">>(
  rows: T[],
  order: WorkOrder = "deadline",
): T[] {
  if (order === "deadline") return rows;
  const sign = order === "waiting" ? 1 : -1;
  return [...rows].sort((a, b) => sign * a.since.localeCompare(b.since));
}

type Selectable = Pick<AssignmentListItem, "case_id" | "requirement_id">;

/** A row of My work, known by its address, the case and the requirement. */
export type WorkRow = AssignmentListItem;

/**
 * My work's rows, one for each requirement and known by its address, the case and the requirement:
 * the reader's own when they are asked themselves, else a delegator's (2), since a person holds one
 * place on a requirement. A take or a release replaces the assignment and leaves the row.
 */
export function byRequirement(rows: AssignmentListItem[]): WorkRow[] {
  const kept = new Map<string, WorkRow>();
  for (const row of rows) {
    const id = `${row.case_id}/${row.requirement_id}`;
    if (!row.on_behalf_of || !kept.has(id)) kept.set(id, { ...row, id });
  }
  return [...kept.values()];
}

/** The search that chooses `row`. */
export const selectionOf = (
  row: Selectable,
): Required<Pick<WorkSearch, "case" | "requirement">> => ({
  case: row.case_id,
  requirement: row.requirement_id,
});

/** Whether `row` is the one `search` chooses. */
export const isSelected = (row: Selectable, search: WorkSearch) =>
  row.case_id === search.case && row.requirement_id === search.requirement;

/**
 * The row to go to once the row `id` is done with: of the rows in `before`, the order shown while it
 * was there, the first after it that is still in `now`, else the nearest before it; none when no
 * other row is left. A row `before` does not hold falls to the first in `now` but itself.
 */
export function nextAfter<T extends { id: string }>(
  before: T[],
  id: string,
  now: T[] = before,
): T | undefined {
  const present = new Map(now.map((row) => [row.id, row]));
  present.delete(id);
  const at = before.findIndex((row) => row.id === id);
  if (at === -1) return present.values().next().value;
  const here = (row: T) => present.has(row.id);
  const found = before.slice(at + 1).find(here) ?? before.slice(0, at).findLast(here);
  return found && present.get(found.id);
}

/** The rows within `reach` of the row at `index`, it among them, to read ahead of the reader. */
export const around = <T>(rows: T[], index: number, reach = 2): T[] =>
  index < 0 ? [] : rows.slice(Math.max(0, index - reach), index + reach + 1);
