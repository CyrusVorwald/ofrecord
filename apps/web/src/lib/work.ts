import type { AssignmentListItem } from "@ofrecord/schemas";

/**
 * My work's search: the row chosen to show beside the list from 1280 px, by its case and the
 * requirement its assignment is on, both or neither, and the evidence item whose document is open
 * in its pane; or `view`, the snoozed rows, where nothing is chosen.
 */
export interface WorkSearch {
  case?: string;
  requirement?: string;
  file?: string;
  view?: "snoozed";
}

const named = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * Reads My work's search: the snoozed view alone; else a case and a requirement, both named, else
 * nothing chosen; and a document open only beside a row chosen.
 */
export function validateWorkSearch(search: Record<string, unknown>): WorkSearch {
  const { case: caseId, requirement, file, view } = search;
  if (view === "snoozed") return { view };
  if (!named(caseId) || !named(requirement)) return {};
  return { case: caseId, requirement, ...(named(file) ? { file } : {}) };
}

type Selectable = Pick<AssignmentListItem, "case_id" | "requirement_id">;

/**
 * A row of My work by what waits on the reader: its case, its requirement, and whose it is (2).
 * An assignment's id changes as a pool's row is taken, so the cursor and the selection hold this.
 */
export const workItemOf = (
  row: Pick<AssignmentListItem, "case_id" | "requirement_id" | "on_behalf_of">,
) => `${row.case_id}:${row.requirement_id}:${row.on_behalf_of ?? ""}`;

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
