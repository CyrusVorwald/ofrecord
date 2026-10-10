import type { AssignmentListItem } from "@ofrecord/schemas";

/**
 * My work's search: the row chosen to show beside the list from 1280 px, by its case and the
 * requirement its assignment is on. Both or neither.
 */
export interface WorkSearch {
  case?: string;
  requirement?: string;
}

/** Reads My work's search: a case and a requirement, both named, else nothing chosen. */
export function validateWorkSearch(search: Record<string, unknown>): WorkSearch {
  const { case: caseId, requirement } = search;
  return typeof caseId === "string" &&
    caseId !== "" &&
    typeof requirement === "string" &&
    requirement
    ? { case: caseId, requirement }
    : {};
}

type Selectable = Pick<AssignmentListItem, "case_id" | "requirement_id">;

/**
 * My work's rows, one for each requirement and known by its address, the case and the requirement:
 * the reader's own when they are asked themselves, else a delegator's (2), since a person holds one
 * place on a requirement. A take or a release replaces the assignment and leaves the row.
 */
export function byRequirement(rows: AssignmentListItem[]): AssignmentListItem[] {
  const kept = new Map<string, AssignmentListItem>();
  for (const row of rows) {
    const id = `${row.case_id}/${row.requirement_id}`;
    if (!row.on_behalf_of || !kept.has(id)) kept.set(id, { ...row, id });
  }
  return [...kept.values()];
}

/** The search that chooses `row`. */
export const selectionOf = (row: Selectable): Required<WorkSearch> => ({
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
