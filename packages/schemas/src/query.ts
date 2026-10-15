import { type AttributeTypeName, caseStates, channels, identificationMethods } from "./lists.ts";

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

/** An operator in words, as a filter chip and a refusal say it; a field of several values says "includes". */
export function operatorWords(op: QueryOperator, many = false): string {
  if (many && op === "any_of") return "includes any of";
  if (many && op === "none_of") return "includes none of";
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
}

const field = (
  key: string,
  name: string,
  kind: FieldKind,
  extra: Partial<Omit<QueryField, "key" | "name" | "kind">> = {},
): QueryField => ({ key, name, kind, many: false, ...extra });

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

/** The fields every row of a subject has, beside its Attributes. */
export const builtInFields: Record<QuerySubject, readonly QueryField[]> = {
  cases: [
    field("process", "Process", "choice"),
    field("process_version", "Process version", "choice"),
    field("state", "State", "choice", { values: caseStates }),
    field("stage", "Stage", "choice", { many: true }),
    field("open_requirement", "Open requirement", "choice", { many: true }),
    field("milestone", "Milestone", "choice", { many: true }),
    field("waiting_on", "Waiting on", "person", { many: true }),
    field("overdue", "Overdue", "yes_no", { operators: ["is"] }),
    field("delivery_failed", "Delivery failed", "yes_no", { operators: ["is"], now_only: true }),
    field("record", "Record", "reference"),
    field("party", "Party", "reference", {
      many: true,
      operators: ["any_of", "none_of", "includes_all"],
    }),
    field("number", "Case number", "number", {
      operators: ["is", "is_not", "less_than", "more_than", "between"],
    }),
    field("title", "Title", "text", { operators: ["contains", "not_contains"] }),
    field("started", "Started", "instant", { operators: ["before", "after", "between"] }),
    field("finished", "Finished", "instant"),
    field("updated", "Last change", "instant", { operators: ["before", "after", "between"] }),
  ],
  requirements: [
    field("requirement", "Requirement", "choice"),
    field("requirement_kind", "Kind", "choice"),
    field("status", "Status", "choice"),
    field("process", "Process", "choice"),
    field("opened", "Opened", "instant"),
    field("due", "Due", "instant"),
    field("closed", "Closed", "instant"),
    field("timeliness", "Timeliness", "choice", { values: timelinessValues }),
    field("waiting_on", "Waiting on", "person", { many: true }),
    field("case", "Case", "case"),
  ],
  decisions: [
    field("outcome", "Outcome", "choice"),
    field("effect", "Effect", "choice"),
    field("requirement", "Requirement", "choice"),
    field("process", "Process", "choice"),
    field("decided_by", "Decided by", "person"),
    field("on_behalf_of", "On behalf of", "person"),
    field("decided", "Decided", "instant", { operators: ["before", "after", "between"] }),
    field("how_identified", "How identified", "choice", { values: identificationMethods }),
    field("channel", "Channel", "choice", { values: channels }),
    field("authority", "Authority", "choice"),
    field("case", "Case", "case"),
  ],
  records: [
    field("title", "Name", "text", { operators: ["contains", "not_contains"] }),
    field("created", "Created", "instant", { operators: ["before", "after", "between"] }),
  ],
};

/** The built-in field of a subject by its key. */
export const builtInField = (subject: QuerySubject, key: string) =>
  builtInFields[subject].find((f) => f.key === key);

/** An Attribute's field key: `attribute:<id>`, or `attribute:<slug>`, which a query resolves to the id. */
export const ATTRIBUTE_FIELD = "attribute:";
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
 * A relative date or instant, as Linear's filters take an ISO 8601 duration: `-P30D` is 30 days
 * before the query's instant, `P7D` a week after; days, weeks, or months.
 */
const RELATIVE = /^([-+]?)P(\d{1,4})([DWM])$/;
export const isRelative = (value: unknown): value is string =>
  typeof value === "string" && RELATIVE.test(value);

/** A relative value as the instant it names from `at`; any other value as it is. */
export function resolveRelative(value: string, at: Date): Date | null {
  const match = RELATIVE.exec(value);
  if (!match) return null;
  const [, sign, count, unit] = match;
  const n = Number(count) * (sign === "-" ? -1 : 1);
  const out = new Date(at.getTime());
  if (unit === "M") out.setUTCMonth(out.getUTCMonth() + n);
  else out.setUTCDate(out.getUTCDate() + n * (unit === "W" ? 7 : 1));
  return out;
}

/** `list-cases`'s flat filters, which stay in the API as names for conditions of the tree. */
export interface LegacyCaseFilters {
  process_id?: string | undefined;
  process_version_id?: string | undefined;
  final_state?: string | undefined;
  assignee_actor_id?: string | undefined;
  overdue?: boolean | undefined;
  delivery_failed?: boolean | undefined;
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
const legacyConditions: {
  [K in keyof LegacyCaseFilters]-?: (v: NonNullable<LegacyCaseFilters[K]>) => QueryFilter;
} = {
  process_id: (v) => anyOf("process", v),
  process_version_id: (v) => anyOf("process_version", v),
  final_state: (v) => anyOf("state", v),
  assignee_actor_id: (v) => anyOf("waiting_on", v),
  overdue: (v) => ({ field: "overdue", op: "is", value: v }),
  delivery_failed: (v) => ({ field: "delivery_failed", op: "is", value: v }),
  stage_id: (v) => anyOf("stage", v),
  requirement_id: (v) => anyOf("open_requirement", v),
  milestone_id: (v) => anyOf("milestone", v),
  record_id: (v) => anyOf("record", v),
  party_record_id: (v) => anyOf("party", v),
  started_from: (v) => ({ not: { field: "started", op: "before", value: iso(v) } }),
  started_until: (v) => ({ field: "started", op: "before", value: iso(v) }),
};
const legacyCaseFilterKeys = Object.keys(legacyConditions) as (keyof LegacyCaseFilters)[];

/** The flat filters given, as conditions of the tree joined with AND; undefined when none is given. */
export function legacyCaseFilter(flat: LegacyCaseFilters): QueryFilter[] {
  return legacyCaseFilterKeys.flatMap((key) => {
    const value = flat[key];
    return value === undefined
      ? []
      : [(legacyConditions[key] as (v: unknown) => QueryFilter)(value)];
  });
}

/** The flat filter a condition is, read back: its key and value, or null when it is no alias. */
function aliasOf(f: QueryFilter): [keyof LegacyCaseFilters, string | boolean] | null {
  if (isNot(f)) {
    const inner = f.not;
    return isCondition(inner) && inner.field === "started" && inner.op === "before"
      ? ["started_from", String(inner.value)]
      : null;
  }
  if (!isCondition(f)) return null;
  for (const key of legacyCaseFilterKeys) {
    const value = singleValue(f);
    if (value === undefined) return null;
    const made = (legacyConditions[key] as (v: unknown) => QueryFilter)(value);
    if (JSON.stringify(made) === JSON.stringify(f)) return [key, value];
  }
  return null;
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
 * `legacyCaseFilter` reading it back to the same tree.
 */
export function splitFlat(filter: QueryFilter | undefined): {
  flat: Partial<Record<keyof LegacyCaseFilters, string | boolean>>;
  rest: QueryFilter | undefined;
} {
  const flat: Partial<Record<keyof LegacyCaseFilters, string | boolean>> = {};
  if (!filter) return { flat, rest: undefined };
  const parts = isAnd(filter) ? filter.and : [filter];
  const rest: QueryFilter[] = [];
  for (const part of parts) {
    const alias = aliasOf(part);
    if (alias && flat[alias[0]] === undefined) flat[alias[0]] = alias[1];
    else rest.push(part);
  }
  return { flat, rest: rest.length === 0 ? undefined : allOf(...rest) };
}
