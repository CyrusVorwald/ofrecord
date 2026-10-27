import type { AssignmentListItem } from "@ofrecord/schemas";
import {
  type AssignmentDueGroup,
  type AssignmentWhose,
  assignmentDueGroups,
  assignmentWhose,
} from "@ofrecord/schemas/lists";
import type { Input, Output } from "./api";

/** My work's deadline groups, the server's (`due`), by the row's `overdue` and `due_soon`. */
export const deadlines = assignmentDueGroups;
export type Deadline = AssignmentDueGroup;
/** Whose a row is, the server's (`whose`): naming the reader, or shared in a pool no one took (IW-4). */
export const whoseValues = assignmentWhose;
export type Whose = AssignmentWhose;
/** How My work orders its rows: by deadline, grouped (the server's), or by how long each has waited. */
export const workOrders = ["deadline", "waiting", "newest"] as const;
export type WorkOrder = (typeof workOrders)[number];
/** How My work groups its rows by deadline: by the deadline itself, or by what the checks found (wave 7, IW-3). */
export const workGroupings = ["deadline", "checks"] as const;
export type WorkGrouping = (typeof workGroupings)[number];

/**
 * What a row's Checks found, the group "What the checks found" puts it in, worst first: a concern;
 * not sure or could not run; still running, which keeps a row out of "found nothing" until its
 * results are in; nothing; set up with no result yet; or none set up. Only the Checks count, never
 * a deadline, and no group says a row is ready: a check is advice, and the decision is a person's.
 */
const checkGroups = ["concern", "unsettled", "running", "clear", "awaited", "none"] as const;
export type CheckGroup = (typeof checkGroups)[number];
export const checkGroupNames: Record<CheckGroup, string> = {
  concern: "A check found a concern",
  unsettled: "A check could not answer",
  running: "Checks still running",
  clear: "Checks found nothing",
  awaited: "No check results yet",
  none: "No checks",
};

/** What My work marks on a row, read beside the rows (`list-work-signals`), by the row's assignment. */
export type WorkSignals = Output<"list-work-signals">["signals"][string];
type Checks = WorkSignals["checks"];
/** A row whose signals are not read yet sits with no check results, and is not marked. */
const UNREAD: Checks = { concerns: 0, unsettled: 0, clear: 0, running: 0, set_up: false };

/** Which of the checks' groups a row whose Checks found `checks` falls in. */
export function checkGroupOf(checks: Checks = UNREAD): CheckGroup {
  const { concerns, unsettled, running, clear, set_up } = checks;
  if (concerns > 0) return "concern";
  if (unsettled > 0) return "unsettled";
  if (running > 0) return "running";
  if (clear > 0) return "clear";
  return set_up ? "awaited" : "none";
}

/** `rows` with the checks' groups in their order, each keeping the order it had (by deadline). */
export const byCheckGroup = <T extends Pick<AssignmentListItem, "id">>(
  rows: T[],
  checksOf: (row: T) => Checks | undefined,
): T[] => checkGroups.flatMap((g) => rows.filter((row) => checkGroupOf(checksOf(row)) === g));

/**
 * `rows` with each case's rows together inside each group (IW-6): a case's later rows move up under
 * its first in that group, which keeps its place, so two requirements of one case never sit apart
 * with another case between them. Groups are runs of `groupOf`, as the list draws them.
 */
export function caseTogether<T extends Pick<AssignmentListItem, "case_id">>(
  rows: T[],
  groupOf: (row: T) => string = () => "",
): T[] {
  const out: T[] = [];
  let run: T[] = [];
  const flush = () => {
    const cases = new Map<string, T[]>();
    for (const row of run) cases.set(row.case_id, [...(cases.get(row.case_id) ?? []), row]);
    for (const together of cases.values()) out.push(...together);
    run = [];
  };
  for (const row of rows) {
    const last = run.at(-1);
    if (last && groupOf(last) !== groupOf(row)) flush();
    run.push(row);
  }
  flush();
  return out;
}

/** Whether a row was opened or changed for the reader after they last looked at My work. */
export function sinceLastLook(
  row: Pick<AssignmentListItem, "since"> & { changed_at: string | undefined },
  seenAt: string | null | undefined,
): "new" | "changed" | undefined {
  if (!seenAt) return undefined;
  const seen = new Date(seenAt).getTime();
  if (new Date(row.since).getTime() > seen) return "new";
  return row.changed_at && new Date(row.changed_at).getTime() > seen ? "changed" : undefined;
}

/** My work's filters, as Filter sets them: a deadline group, whose, a requirement by name, a Project, a process. */
export interface WorkFilters {
  due?: Deadline;
  whose?: Whose;
  ask?: string;
  project?: string;
  /** Optional as other pages' searches name it, so a search reducer reads either. */
  process?: string | undefined;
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
  /** By deadline unless it names what the checks found; only while ordered by deadline. */
  grouping?: Exclude<WorkGrouping, "deadline">;
}

/** A change to My work's search: what it names set, what it names undefined unset. */
export type WorkPatch = { [K in keyof WorkSearch]?: WorkSearch[K] | undefined };

const named = (value: unknown): value is string => typeof value === "string" && value !== "";
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  values.includes(value as T);

/** Reads My work's filters and order, each left out when it names nothing it may be. */
function validateList(
  search: Record<string, unknown>,
): WorkFilters & Pick<WorkSearch, "order" | "grouping"> {
  const { due, whose, ask, project, process, order, grouping } = search;
  return {
    ...(oneOf(deadlines, due) ? { due } : {}),
    ...(oneOf(whoseValues, whose) ? { whose } : {}),
    ...(named(ask) ? { ask } : {}),
    ...(named(project) ? { project } : {}),
    ...(named(process) ? { process } : {}),
    ...(order === "waiting" || order === "newest" ? { order } : {}),
    ...(grouping === "checks" && order !== "waiting" && order !== "newest" ? { grouping } : {}),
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
/**
 * The reader's own rows first, then each delegator's together, in the order given, so asks made
 * theirs by a delegation sit under their own heading (wave 7, daily walkthrough D-5).
 */
export function forOthersLast<T extends Pick<AssignmentListItem, "on_behalf_of">>(
  rows: readonly T[],
): T[] {
  const own = rows.filter((row) => !row.on_behalf_of);
  const others = rows.filter((row) => row.on_behalf_of);
  const whose = [...new Set(others.map((row) => row.on_behalf_of))];
  return [...own, ...whose.flatMap((id) => others.filter((row) => row.on_behalf_of === id))];
}

/** The heading key of a delegator's rows, `for:<actor id>`. */
export const forKey = (actorId: string) => `for:${actorId}`;

export const deadlineOf = (row: Pick<AssignmentListItem, "overdue" | "due_soon">): Deadline => {
  if (row.overdue) return "overdue";
  return row.due_soon ? "due_soon" : "later";
};

/** Whose a row is, as the server's `whose` judges it: shared while it names no person. */
export const whoseOf = (row: Pick<AssignmentListItem, "assignee_actor_id">): Whose =>
  row.assignee_actor_id === null ? "shared" : "named";

/** Whether any filter is set. */
export const filtered = (search: WorkPatch) =>
  search.due !== undefined ||
  search.whose !== undefined ||
  search.ask !== undefined ||
  search.project !== undefined ||
  search.process !== undefined;

/** `list-assignments`' input, as My work reads it, less the cursor. */
export type WorkParams = Omit<Input<"list-assignments">, "cursor">;

/** The orders Display offers, as `list-assignments` sorts. */
const sorts: Record<WorkOrder, Pick<WorkParams, "sort" | "direction">> = {
  deadline: { sort: "due" },
  waiting: { sort: "opened" },
  newest: { sort: "opened", direction: "desc" },
};

/**
 * The read `search` asks for: what waits on the reader, filtered and ordered on the server, so a
 * filter reaches every row, not only the pages read; the row chosen is not part of it.
 */
export const workParams = (search: WorkFilters & Pick<WorkSearch, "order">): WorkParams => ({
  mine: true,
  ...sorts[search.order ?? "deadline"],
  ...(search.due ? { due: search.due } : {}),
  ...(search.whose ? { whose: search.whose } : {}),
  ...(search.ask ? { requirement_name: search.ask } : {}),
  ...(search.project ? { project_id: search.project } : {}),
  ...(search.process ? { process_id: search.process } : {}),
  limit: 25,
});

/**
 * Whether a row the store holds meets the filters of a list read with `params`, as the server
 * judges them: open, in the deadline group, whose, of the requirement, Project, and process named. A
 * row carries all five, so the client judges each change to a row it holds without asking the server.
 */
export function assignmentMeets(params: Partial<WorkParams>, row: AssignmentListItem): boolean {
  return (
    row.status === "open" &&
    (params.due === undefined || deadlineOf(row) === params.due) &&
    (params.whose === undefined || whoseOf(row) === params.whose) &&
    (params.requirement_name === undefined || row.requirement_name === params.requirement_name) &&
    (params.project_id === undefined || row.project_id === params.project_id) &&
    (params.process_id === undefined || row.process_id === params.process_id)
  );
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

/**
 * The rows listed now with `held`, the row the reader is reading, kept where it was in `before`
 * after the last row before it that is still listed, once another's hand took it from the list: the
 * cursor and the pane stay on it until the reader moves on, as Linear's inbox holds the issue being
 * read (exploratory X-S2). Unchanged while it is still listed.
 */
export function heldInPlace<T extends { id: string }>(now: T[], held: T, before: T[]): T[] {
  if (now.some((row) => row.id === held.id)) return now;
  const listed = new Set(now.map((row) => row.id));
  const at = before.findIndex((row) => row.id === held.id);
  const after = before.slice(0, Math.max(at, 0)).findLast((row) => listed.has(row.id));
  const index = after
    ? now.findIndex((row) => row.id === after.id) + 1
    : at === -1
      ? now.length
      : 0;
  return [...now.slice(0, index), held, ...now.slice(index)];
}

/** The rows within `reach` of the row at `index`, it among them, to read ahead of the reader. */
export const around = <T>(rows: T[], index: number, reach = 2): T[] =>
  index < 0 ? [] : rows.slice(Math.max(0, index - reach), index + reach + 1);
