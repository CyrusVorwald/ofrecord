import { contextShapes } from "./context.ts";
import {
  type AttributeTypeName,
  authorities,
  caseStates,
  channels,
  identificationMethods,
  outcomeEffects,
  requirementKinds,
  requirementStatuses,
} from "./lists.ts";
import { isRowId, LOWER_UUID } from "./uuid.ts";
import { localTime, wallTime } from "./wall-time.ts";

/**
 * The case query (docs/api-surface.md, The case query; DECISIONS.md, The case query is one typed
 * filter tree): one filter tree over Cases, Requirements, Decisions, and Records, read as of an
 * instant. Every list, View, Audit package, Insight, and tool that chooses rows chooses them with
 * it, as Linear's one predicate tree feeds its lists, Insights, dashboards, and views. Plain data
 * with no zod, so the browser holds the same words, operators, and refusals as the server; the zod
 * form is `case-query.ts`, the evaluation `query-match.ts`, the SQL the service's `query/`.
 */

/** What a query chooses: Cases, case Requirements, Decisions, or Records of one Object. */
export const querySubjects = ["cases", "requirements", "decisions", "records"] as const;
export type QuerySubject = (typeof querySubjects)[number];

/**
 * What a field holds, which fixes the operators it takes: text; a number (an amount, a rating);
 * a date; an instant; a choice of fixed values (an option, a state, a Process); a person; a
 * Record; yes or no; and, on a Requirement or a Decision, its Case, matched by a Case filter.
 * @public
 */
export const fieldKinds = [
  "text",
  "number",
  "date",
  "instant",
  "choice",
  "person",
  "reference",
  "yes_no",
  "case",
] as const;
export type FieldKind = (typeof fieldKinds)[number];

/** Every operator, as the wire names it. */
export const queryOperators = [
  "contains",
  "not_contains",
  "is",
  "is_not",
  "less_than",
  "more_than",
  "before",
  "after",
  "between",
  "any_of",
  "none_of",
  "includes_all",
  "is_empty",
  "is_not_empty",
  "matches",
] as const;
export type QueryOperator = (typeof queryOperators)[number];

/** Operators that take no value. */
export const valuelessOperators: readonly QueryOperator[] = ["is_empty", "is_not_empty"];

/**
 * Each negative operator and the positive it is exactly the negation of, including for a row with
 * no value: "is none of" holds wherever "is any of" does not (DECISIONS.md, The case query).
 */
export const negations: Partial<Record<QueryOperator, QueryOperator>> = {
  not_contains: "contains",
  is_not: "is",
  none_of: "any_of",
  is_not_empty: "is_empty",
};

const ordered = ["is", "is_not", "between", "is_empty", "is_not_empty"] as const;

/** The operators a kind takes, closed (data-model.md, Attribute types; design 4.1). */
export function operatorsOf(field: Pick<QueryField, "kind" | "many" | "operators">) {
  if (field.operators) return field.operators;
  switch (field.kind) {
    case "text":
      return ["contains", "not_contains", "is_empty", "is_not_empty"] as const;
    case "number":
      return ["is", "is_not", "less_than", "more_than", ...ordered.slice(2)] as const;
    case "date":
      return ["is", "is_not", "before", "after", ...ordered.slice(2)] as const;
    case "instant":
      return ["before", "after", ...ordered.slice(2)] as const;
    case "yes_no":
      return ["is", "is_empty", "is_not_empty"] as const;
    case "case":
      return ["matches"] as const;
    default:
      return field.many
        ? (["any_of", "none_of", "includes_all", "is_empty", "is_not_empty"] as const)
        : (["any_of", "none_of", "is_empty", "is_not_empty"] as const);
  }
}

/**
 * An operator in words, as a filter's menu and a refusal say it, in Linear's words whatever the
 * field holds: "is any of", "is none of" (owner, 28 October). A condition of one chosen value says
 * "is" or "is not" (`conditionWords`).
 */
export function operatorWords(op: QueryOperator): string {
  return words[op];
}
const words: Record<QueryOperator, string> = {
  contains: "contains",
  not_contains: "does not contain",
  is: "is",
  is_not: "is not",
  less_than: "less than",
  more_than: "more than",
  before: "before",
  after: "after",
  between: "between",
  any_of: "is any of",
  none_of: "is none of",
  includes_all: "includes all of",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  matches: "matches",
};

/** A field a query can test: its key, its name as the list shows it, and what it holds. */
export interface QueryField {
  key: string;
  name: string;
  kind: FieldKind;
  /** Whether a row may hold several values: a Case's active Stages, a multi-select's options. */
  many: boolean;
  /** A narrower set of operators than the kind's, where the field cannot answer every one. */
  operators?: readonly QueryOperator[];
  /** The values a closed choice may take, where the list is fixed in code. */
  values?: readonly string[];
  /** Whether it can be read as of an earlier instant; one known only now refuses `as_of`. */
  now_only?: boolean;
  /**
   * Whether a person's value may also be a Role's pool, `role:<name>`, as Waiting on takes "Finance
   * role", or a person an open assignment names, `actor:<id>`, the keys the case list groups
   * Waiting on by (wave 7, RL-4 and CL-4); a person's id alone is any open assignment that asks them.
   */
  roles?: boolean;
  /**
   * False where an Insight may not slice or segment by it, though the filter takes it: no one value
   * per row to group by, a value known only now, or the reader's own (packages/schemas, insights.ts
   * `sliceable`).
   */
  slice?: false;
}

const ROLE_VALUE = "role:";
const ACTOR_VALUE = "actor:";
/** A Role's pool as a value of Waiting on, by the Role's name: `role:Finance` (wave 7, RL-4). */
const roleValue = (name: string) => `${ROLE_VALUE}${name}`;
/** The Role a value names, or null for anything else. */
export const roleOfValue = (value: string): string | null =>
  value.startsWith(ROLE_VALUE) && value.length > ROLE_VALUE.length
    ? value.slice(ROLE_VALUE.length)
    : null;
/** The person a value names as an open assignment's own (`actor:<id>`), or null for anything else. */
export const actorOfValue = (value: string): string | null =>
  value.startsWith(ACTOR_VALUE) && isRowId(value.slice(ACTOR_VALUE.length))
    ? value.slice(ACTOR_VALUE.length)
    : null;

const field = (
  key: string,
  name: string,
  kind: FieldKind,
  extra: Partial<Omit<QueryField, "key" | "name" | "kind">> = {},
): QueryField => ({ key, name, kind, many: false, ...extra });

/** A Case's state as a reader reads it: in a filter's words, a group heading, or a selection. */
export const caseStateWords: Record<(typeof caseStates)[number], string> = {
  active: "Active",
  approved: "Approved",
  closed: "Closed",
  rejected: "Rejected",
};

/**
 * How a Requirement stands against its due time, derived on read at the query's instant, as
 * Linear derives a service level's status from stored times (design 3.4).
 */
export const timelinessValues = [
  "on_time",
  "late",
  "overdue",
  "due_within_day",
  "due_within_week",
  "not_due",
  "no_due",
] as const;
export const timelinessWords: Record<(typeof timelinessValues)[number], string> = {
  on_time: "Decided on time",
  late: "Decided late",
  overdue: "Overdue",
  due_within_day: "Due within a day",
  due_within_week: "Due within a week",
  not_due: "Not due yet",
  no_due: "No due time",
};

/**
 * Whether a Decision's decider opened the Evidence it names before deciding (wave 6, Insights):
 * opened one of the named documents, named documents but opened none, or named no document.
 */
export const evidenceStates = ["opened", "named_not_opened", "none_named"] as const;
export const evidenceWords: Record<(typeof evidenceStates)[number], string> = {
  opened: "Opened before deciding",
  named_not_opened: "Named, not opened",
  none_named: "No evidence named",
};

/** The fields every row of a subject has, beside its Attributes. */
export const builtInFields: Record<QuerySubject, readonly QueryField[]> = {
  cases: [
    field("process", "Process", "choice"),
    field("process_version", "Process version", "choice"),
    field("state", "State", "choice", { values: caseStates }),
    field("stage", "Stage", "choice", { many: true }),
    field("open_requirement", "Open step", "choice", { many: true }),
    field("milestone", "Milestone", "choice", { many: true }),
    field("waiting_on", "Waiting on", "person", { many: true, roles: true }),
    field("overdue", "Overdue", "yes_no", { operators: ["is"] }),
    // Known only now, so no earlier instant groups by it.
    field("delivery_failed", "Delivery failed", "yes_no", {
      operators: ["is"],
      now_only: true,
      slice: false,
    }),
    // The engine's verdict that no one can act on an open requirement (`noOneCanAct`,
    // engine/src/status.ts): it waits on no one, a barred or decided assignee counting as no one (CL-1).
    // Not a slice: it is a test in its own SQL, with no column to group by (service insights/rows.ts).
    field("no_one_able", "No one can act", "yes_no", { operators: ["is"], slice: false }),
    // Who started the case: the Member an App filed it for, else who started it (CMP-1).
    field("started_by", "Started by", "person"),
    // Whether the reader follows the case (ADR 0012).
    field("following", "Following", "yes_no", { operators: ["is"], now_only: true, slice: false }),
    // A case's own Record is one per row, so grouping by it groups nothing.
    field("record", "Record", "reference", { slice: false }),
    // Tested by its own SQL, with no one value per row.
    field("party", "Party", "reference", {
      many: true,
      operators: ["any_of", "none_of", "includes_all"],
      slice: false,
    }),
    // What is connected from other apps (ADR 0014, section 7): `teams.chat_thread`, and the
    // Parties whose people wrote it. Linked items only; a suggestion is not yet the Case's.
    field("context", "Connected", "choice", { many: true, values: contextShapes }),
    field("context_from", "Connected from", "reference", {
      many: true,
      operators: ["any_of", "none_of", "includes_all"],
    }),
    field("number", "Case number", "number", {
      operators: ["is", "is_not", "less_than", "more_than", "between"],
    }),
    field("title", "Title", "text", { operators: ["contains", "not_contains"] }),
    field("started", "Started", "instant", { operators: ["before", "after", "between"] }),
    field("finished", "Ended", "instant"),
    field("updated", "Last change", "instant", { operators: ["before", "after", "between"] }),
  ],
  requirements: [
    field("requirement", "Step", "choice"),
    field("requirement_kind", "Kind", "choice", { values: requirementKinds }),
    field("status", "Status", "choice", { values: requirementStatuses }),
    field("process", "Process", "choice"),
    field("opened", "Opened", "instant"),
    field("due", "Due", "instant"),
    field("closed", "Closed", "instant"),
    field("timeliness", "On time or late", "choice", { values: timelinessValues }),
    field("waiting_on", "Waiting on", "person", { many: true, roles: true }),
    field("case", "Case", "case", { slice: false }),
  ],
  decisions: [
    field("outcome", "Outcome", "choice"),
    field("effect", "Effect", "choice", { values: outcomeEffects }),
    field("requirement", "Step", "choice"),
    field("process", "Process", "choice"),
    field("decided_by", "Decided by", "person"),
    field("on_behalf_of", "On behalf of", "person"),
    field("decided", "Decided", "instant", { operators: ["before", "after", "between"] }),
    field("how_identified", "How identified", "choice", { values: identificationMethods }),
    field("channel", "Channel", "choice", { values: channels }),
    field("authority", "Authority", "choice", { values: authorities }),
    field("evidence", "Evidence", "choice", { values: evidenceStates }),
    // The Policy versions in force when it was decided, which its Requirement cites (wave 7, AU-9).
    field("policy_version", "Policy version", "choice", {
      many: true,
      operators: ["any_of", "none_of", "includes_all"],
    }),
    field("case", "Case", "case", { slice: false }),
  ],
  records: [
    field("title", "Name", "text", { operators: ["contains", "not_contains"] }),
    field("created", "Created", "instant", { operators: ["before", "after", "between"] }),
  ],
};

/** The kinds whose values a filter menu counts: a closed set, a person, a Record, or yes or no. */
const countableKinds: readonly FieldKind[] = ["choice", "person", "reference", "yes_no"];
/** Whether a filter menu counts a field of `kind` value by value (schemas D-11). */
export const isCountable = (kind: FieldKind): boolean => countableKinds.includes(kind);
/** The built-in fields of `subject` a filter menu counts, by key. */
export const countableFields = (subject: QuerySubject): string[] =>
  builtInFields[subject].filter((f) => isCountable(f.kind)).map((f) => f.key);

/** The built-in field of a subject by its key. */
export const builtInField = (subject: QuerySubject, key: string) =>
  builtInFields[subject].find((f) => f.key === key);

/** An Attribute's field key: `attribute:<id>`, or `attribute:<slug>`, which a query resolves to the id. */
export const ATTRIBUTE_FIELD = "attribute:";
/** An Attribute as a key a list orders, groups, or shows a column by: `attribute:<id>`, the id in lower case. */
export const ATTRIBUTE_KEY = new RegExp(`^${ATTRIBUTE_FIELD}${LOWER_UUID}$`);
export const isAttributeKey = (key: string): boolean => ATTRIBUTE_KEY.test(key);
export const attributeRef = (key: string) =>
  key.startsWith(ATTRIBUTE_FIELD) ? key.slice(ATTRIBUTE_FIELD.length) : null;

/**
 * What an Attribute of a type holds as a query field; an address is not a field, since it has no
 * one value to compare (DECISIONS.md, The case query).
 */
export function attributeKind(
  type: AttributeTypeName,
  multiValue: boolean,
): Pick<QueryField, "kind" | "many"> | null {
  switch (type) {
    case "text":
    case "email":
    case "phone":
      return { kind: "text", many: multiValue };
    case "number":
    case "rating":
    case "currency":
      return { kind: "number", many: multiValue };
    case "date":
      return { kind: "date", many: multiValue };
    case "timestamp":
      return { kind: "instant", many: multiValue };
    case "checkbox":
      return { kind: "yes_no", many: false };
    case "select":
      return { kind: "choice", many: false };
    case "multi_select":
      return { kind: "choice", many: true };
    case "record_reference":
      return { kind: "reference", many: multiValue };
    case "actor_reference":
      return { kind: "person", many: multiValue };
    default:
      return null;
  }
}

/** One test of one field: `{field, op, value}`. */
export interface QueryCondition {
  field: string;
  op: QueryOperator;
  value?: QueryValue | undefined;
}
/** A value a condition compares with: one, a pair for `between`, a list, or a Case filter. */
export type QueryValue = string | number | boolean | readonly (string | number)[] | QueryFilter;

/** The tree: all of, any of, not, or one condition. `{and: []}` holds for every row. */
export type QueryFilter =
  | { and: readonly QueryFilter[] }
  | { or: readonly QueryFilter[] }
  | { not: QueryFilter }
  | QueryCondition;

/** How deep a tree may nest, how many conditions it may hold, and how many values one may list. */
export const QUERY_LIMITS = { depth: 4, conditions: 50, values: 100, text: 200 } as const;

export const isAnd = (f: QueryFilter): f is { and: readonly QueryFilter[] } => "and" in f;
export const isOr = (f: QueryFilter): f is { or: readonly QueryFilter[] } => "or" in f;
export const isNot = (f: QueryFilter): f is { not: QueryFilter } => "not" in f;
export const isCondition = (f: QueryFilter): f is QueryCondition => "field" in f;

/** Every condition of a tree, nested Case filters left whole. */
export function conditionsOf(filter: QueryFilter): QueryCondition[] {
  if (isAnd(filter)) return filter.and.flatMap(conditionsOf);
  if (isOr(filter)) return filter.or.flatMap(conditionsOf);
  if (isNot(filter)) return conditionsOf(filter.not);
  return [filter as QueryCondition];
}

/** The conditions joined with AND, leaving out nothing: no filter given reads as every row. */
export function allOf(...filters: (QueryFilter | undefined)[]): QueryFilter {
  const given = filters.filter((f): f is QueryFilter => f !== undefined);
  const flat = given.flatMap((f) => (isAnd(f) ? f.and : [f]));
  return flat.length === 1 ? (flat[0] as QueryFilter) : { and: flat };
}

/**
 * A relative date, as Linear's filters take an ISO 8601 duration: `-P30D` is the day 30 days
 * before the query's day, `P1W` a week after, `P0D` the query's day itself; days, weeks, or
 * months. The query's day is the day its instant falls on in the Organization calendar's time
 * zone, the zone deadlines count in (DECISIONS.md, Relative dates count in the Organization's
 * calendar), so "the last 4 weeks" means the same days to everyone in the Organization.
 */
const RELATIVE = /^([-+]?)P(\d{1,4})([DWM])$/;

/** A relative value's parts, `-P30D` as minus 30 days; null for any other value. */
export function parseRelative(
  value: unknown,
): { sign: "-" | "+"; count: number; unit: "D" | "W" | "M" } | null {
  const match = typeof value === "string" ? RELATIVE.exec(value) : null;
  if (!match) return null;
  const [, sign, count, unit] = match;
  return { sign: sign === "-" ? "-" : "+", count: Number(count), unit: unit as "D" | "W" | "M" };
}
export const isRelative = (value: unknown): value is string => parseRelative(value) !== null;

/** The day an instant falls on in a zone, `YYYY-MM-DD`. */
export const dayIn = (at: Date, timeZone: string): string =>
  new Date(wallTime(at, timeZone)).toISOString().slice(0, 10);

/**
 * The instant a day begins in a zone, its local midnight; where a clock change skips midnight, the
 * first instant after the gap (`localTime`). That holds for every gap that begins at midnight, as
 * every one does in 2025 and 2026; a gap that spans midnight without starting at it (23:30 to
 * 00:30) would need the first instant whose day is `day`, as Temporal's `startOfDay` reads it.
 */
export const dayStart = (day: string, timeZone: string): Date =>
  localTime(new Date(`${day}T00:00:00Z`), 0, timeZone);

/** A day `n` days after another, both `YYYY-MM-DD`. */
export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A relative value as the day it names from `at` in `timeZone`; null for any other value. */
export function resolveRelative(value: string, at: Date, timeZone = "UTC"): string | null {
  const parts = parseRelative(value);
  if (!parts) return null;
  const n = parts.count * (parts.sign === "-" ? -1 : 1);
  const today = dayIn(at, timeZone);
  if (parts.unit !== "M") return addDays(today, n * (parts.unit === "W" ? 7 : 1));
  // Past the target month's last day, its last day, as Postgres's month interval and Temporal's
  // constrain read one: a month before 31 March is 28 February.
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  // setUTCFullYear, since Date.UTC reads a year below 100 as one in the 1900s.
  const utc = (monthIndex: number, dayOfMonth: number) => {
    const out = new Date(0);
    out.setUTCFullYear(year, monthIndex, dayOfMonth);
    return out;
  };
  // Day 0 of the month after the target month is the target month's last day.
  const last = utc(month + n, 0).getUTCDate();
  return utc(month - 1 + n, Math.min(day, last))
    .toISOString()
    .slice(0, 10);
}

/** `list-cases`'s flat filters, which stay in the API as names for conditions of the tree. */
export interface CaseFilterShortcuts {
  process_id?: string | undefined;
  process_version_id?: string | undefined;
  final_state?: string | undefined;
  assignee_actor_id?: string | undefined;
  waiting_on_role?: string | undefined;
  overdue?: boolean | undefined;
  delivery_failed?: boolean | undefined;
  no_one_able?: boolean | undefined;
  started_by?: string | undefined;
  following?: boolean | undefined;
  stage_id?: string | undefined;
  requirement_id?: string | undefined;
  milestone_id?: string | undefined;
  record_id?: string | undefined;
  party_record_id?: string | undefined;
  started_from?: Date | string | undefined;
  started_until?: Date | string | undefined;
}

const anyOf = (field: string, value: string): QueryCondition => ({
  field,
  op: "any_of",
  value: [value],
});
const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);

/** Each flat filter's condition, in `list-cases`'s order; the one meaning both forms share. */
const shortcutTable: {
  [K in keyof CaseFilterShortcuts]-?: (v: NonNullable<CaseFilterShortcuts[K]>) => QueryFilter;
} = {
  process_id: (v) => anyOf("process", v),
  process_version_id: (v) => anyOf("process_version", v),
  final_state: (v) => anyOf("state", v),
  assignee_actor_id: (v) => anyOf("waiting_on", v),
  waiting_on_role: (v) => anyOf("waiting_on", roleValue(v)),
  overdue: (v) => ({ field: "overdue", op: "is", value: v }),
  delivery_failed: (v) => ({ field: "delivery_failed", op: "is", value: v }),
  no_one_able: (v) => ({ field: "no_one_able", op: "is", value: v }),
  started_by: (v) => anyOf("started_by", v),
  following: (v) => ({ field: "following", op: "is", value: v }),
  stage_id: (v) => anyOf("stage", v),
  requirement_id: (v) => anyOf("open_requirement", v),
  milestone_id: (v) => anyOf("milestone", v),
  record_id: (v) => anyOf("record", v),
  party_record_id: (v) => anyOf("party", v),
  started_from: (v) => ({ not: { field: "started", op: "before", value: iso(v) } }),
  started_until: (v) => ({ field: "started", op: "before", value: iso(v) }),
};
const shortcutKeys = Object.keys(shortcutTable) as (keyof CaseFilterShortcuts)[];

/** The flat filters given, as conditions of the tree to join with AND; none when none is given. */
export function shortcutConditions(flat: CaseFilterShortcuts): QueryFilter[] {
  return shortcutKeys.flatMap((key) => {
    const value = flat[key];
    return value === undefined ? [] : [(shortcutTable[key] as (v: unknown) => QueryFilter)(value)];
  });
}

/** The flat filter a condition is, read back: its key and value, or null when it is no alias. */
function aliasOf(f: QueryFilter): [keyof CaseFilterShortcuts, string | boolean] | null {
  if (isNot(f)) {
    const inner = f.not;
    return isCondition(inner) && inner.field === "started" && inner.op === "before"
      ? ["started_from", String(inner.value)]
      : null;
  }
  if (!isCondition(f)) return null;
  const value = singleValue(f);
  if (value === undefined) return null;
  const waiting = waitingOnAlias(f, value);
  if (waiting !== undefined) return waiting;
  for (const key of shortcutKeys) {
    const made = (shortcutTable[key] as (v: unknown) => QueryFilter)(value);
    if (
      isCondition(made) &&
      made.field === f.field &&
      made.op === f.op &&
      Array.isArray(made.value) === Array.isArray(f.value) &&
      singleValue(made) === value
    )
      return [key, value];
  }
  return null;
}
/**
 * Waiting on's own flat names (RL-4): a Role's pool is `waiting_on_role`, by the Role's name, never
 * a person's, and a person an assignment names has none, staying in the tree; undefined for any
 * other value, which the flat filters' table reads back.
 */
function waitingOnAlias(
  f: QueryCondition,
  value: string | boolean,
): [keyof CaseFilterShortcuts, string] | null | undefined {
  if (f.field !== "waiting_on" || typeof value !== "string") return undefined;
  const role = roleOfValue(value);
  if (role !== null)
    return f.op === "any_of" && Array.isArray(f.value) ? ["waiting_on_role", role] : null;
  return value.startsWith("actor:") ? null : undefined;
}

const singleValue = (c: QueryCondition): string | boolean | undefined =>
  Array.isArray(c.value) && c.value.length === 1
    ? String(c.value[0])
    : typeof c.value === "string" || typeof c.value === "boolean"
      ? c.value
      : undefined;

/**
 * A filter split into the flat filters its top-level conditions name, each at most once, and the
 * rest of the tree: how an address carries the case query readably (`final_state=active`), with
 * `shortcutConditions` reading it back to the same tree. A part becomes a flat filter only where
 * `keeps` takes its value, so one the flat name cannot hold (a relative Started) stays in the rest.
 */
export function splitFlat(
  filter: QueryFilter | undefined,
  keeps: (key: keyof CaseFilterShortcuts, value: string | boolean) => boolean = () => true,
): {
  flat: Partial<Record<keyof CaseFilterShortcuts, string | boolean>>;
  rest: QueryFilter | undefined;
} {
  const flat: Partial<Record<keyof CaseFilterShortcuts, string | boolean>> = {};
  if (!filter) return { flat, rest: undefined };
  const parts = isAnd(filter) ? filter.and : [filter];
  const rest: QueryFilter[] = [];
  for (const part of parts) {
    const alias = aliasOf(part);
    if (alias && flat[alias[0]] === undefined && keeps(alias[0], alias[1]))
      flat[alias[0]] = alias[1];
    else rest.push(part);
  }
  return { flat, rest: rest.length === 0 ? undefined : allOf(...rest) };
}
