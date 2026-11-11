import {
  actorOfValue,
  dayIn,
  type FieldKind,
  isAnd,
  isNot,
  isOr,
  isRelative,
  operatorsOf,
  operatorWords,
  parseRelative,
  QUERY_LIMITS,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
  type QueryOperator,
  type QuerySubject,
  type QueryValue,
  resolveRelative,
  roleOfValue,
  valuelessOperators,
} from "./query.ts";
import { isRowId } from "./uuid.ts";
import { isDayText, isInstantText, wallTime } from "./wall-time.ts";

/**
 * Whether a case query can run, and the sentence that says why not (docs/api-surface.md, The case
 * query): the same refusal reaches the web, the API, and an Agent, since every one of them checks
 * with this. Plain data, no zod.
 */

/** Where a refusal is, as the API's issues name a path, and what it says. */
export interface QueryRefusal {
  path: (string | number)[];
  message: string;
}

/** What checking a tree needs: its subject, how to find a field, and whether it is read as of a time. */
export interface QueryScope {
  subject: QuerySubject;
  /**
   * The field a key names; `ambiguous` for a slug several Attributes share, and `defer` for one
   * this check leaves to a later one that knows the Project's Attributes.
   */
  fieldOf(subject: QuerySubject, key: string): QueryField | undefined | "ambiguous" | "defer";
  asOf: boolean;
}

const isDate = (v: unknown) => typeof v === "string" && (isRelative(v) || isDayText(v));
const isInstant = (v: unknown) => typeof v === "string" && (isRelative(v) || isInstantText(v));
const isNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** "a, b, or c". */
const listWords = (items: readonly string[], last = "or") =>
  items.length <= 2
    ? items.join(` ${last} `)
    : `${items.slice(0, -1).join(", ")}, ${last} ${items.at(-1)}`;

/** What one value of a kind is, for "needs …" and the check. */
const single: Record<"number" | "date" | "instant", [what: string, ok: (v: unknown) => boolean]> = {
  number: ["a number", isNumber],
  date: [
    "a date, such as 2026-10-15, or a time before or after the query's, such as -P30D",
    isDate,
  ],
  instant: [
    "a time, such as 2026-10-15T09:00:00Z, or one before or after the query's, such as -P30D",
    isInstant,
  ],
};

type ValueCheck = (
  said: string,
  op: QueryOperator,
  value: QueryValue,
  field: QueryField,
) => string | null;

const textProblem: ValueCheck = (said, _op, value) =>
  typeof value === "string" && value.length > 0 && value.length <= QUERY_LIMITS.text
    ? null
    : `${said} needs text of at most ${QUERY_LIMITS.text} characters.`;

/** How each kind checks the value of an operator that takes one. */
const kindProblems: Record<FieldKind, ValueCheck> = {
  text: textProblem,
  number: (said, op, value) => orderedProblem(said, op, value, single.number),
  date: (said, op, value) => orderedProblem(said, op, value, single.date),
  instant: (said, op, value) => orderedProblem(said, op, value, single.instant),
  choice: (said, _op, value, field) => listProblem(field, said, value),
  person: (said, _op, value, field) => listProblem(field, said, value),
  reference: (said, _op, value, field) => listProblem(field, said, value),
  yes_no: (said, _op, value) => (typeof value === "boolean" ? null : `${said} needs yes or no.`),
  case: (said, _op, value) =>
    typeof value === "object" && !Array.isArray(value) ? null : `${said} needs a case filter.`,
};

/** Why `value` is not the value `op` on `field` takes, or null when it is. */
function valueProblem(field: QueryField, op: QueryOperator, value: QueryValue | undefined) {
  const said = `${field.name} ${operatorWords(op)}`;
  if (valuelessOperators.includes(op))
    return value === undefined ? null : `${said} takes no value.`;
  if (value === undefined) return `${said} needs a value.`;
  return kindProblems[field.kind](said, op, value, field);
}

function orderedProblem(
  said: string,
  op: QueryOperator,
  value: QueryValue,
  [what, ok]: [string, (v: unknown) => boolean],
) {
  if (op !== "between") return ok(value) ? null : `${said} needs ${what}.`;
  const pair = Array.isArray(value) ? value : [];
  if (pair.length !== 2 || !pair.every(ok)) return `${said} needs two values, each ${what}.`;
  return null;
}

function listProblem(field: QueryField, said: string, value: QueryValue) {
  const list = Array.isArray(value) ? (value as unknown[]) : null;
  if (!list || list.length === 0 || list.length > QUERY_LIMITS.values)
    return `${said} needs a list of 1 to ${QUERY_LIMITS.values} values.`;
  const fits = (v: unknown) => {
    if (typeof v !== "string" || v.length === 0 || v.length > QUERY_LIMITS.text) return false;
    if (field.kind === "person")
      return (
        v === "me" ||
        isRowId(v) ||
        (field.roles === true && (roleOfValue(v) !== null || actorOfValue(v) !== null))
      );
    if (field.kind === "reference") return isRowId(v);
    return true;
  };
  const bad = list.find((v) => !fits(v));
  if (bad !== undefined) {
    const what =
      field.kind === "person"
        ? field.roles
          ? "a person's id, me, role:<name>, or actor:<id>"
          : "a person's id or me"
        : field.kind === "reference"
          ? "a record's id"
          : "a value";
    return `${said} needs each value to be ${what}.`;
  }
  const values = field.values;
  const unknown = values ? list.find((v) => !values.includes(v as string)) : undefined;
  return unknown === undefined ? null : `${field.name} has no value ${String(unknown)}.`;
}

/** Why one condition cannot run, or null when it can. */
function conditionProblem(c: QueryCondition, scope: QueryScope): string | null {
  const field = scope.fieldOf(scope.subject, c.field);
  if (field === "defer") return null;
  if (field === "ambiguous")
    return `Several attributes are called ${c.field.split(":")[1]}; name one by its id.`;
  if (!field) return `No field is called ${c.field}.`;
  const allowed = operatorsOf(field);
  if (!allowed.includes(c.op as never)) {
    const choices = allowed.map((op) => operatorWords(op));
    return `${field.name} cannot use ${operatorWords(c.op)}; choose ${listWords(choices)}.`;
  }
  if (scope.asOf && field.now_only)
    return `${field.name} is known only now; clear the as of time or this filter.`;
  return valueProblem(field, c.op, c.value);
}

/** A tree's branches with their paths, or null for a condition. */
function branchesOf(f: QueryFilter, path: (string | number)[]) {
  if (isAnd(f)) return f.and.map((child, i) => ({ child, path: [...path, "and", i] }));
  if (isOr(f)) return f.or.map((child, i) => ({ child, path: [...path, "or", i] }));
  if (isNot(f)) return [{ child: f.not, path: [...path, "not"] }];
  return null;
}

/** A walk of a tree, counting its conditions as it goes. */
class Walk {
  conditions = 0;

  refusal(
    f: QueryFilter,
    path: (string | number)[],
    depth: number,
    at: QueryScope,
  ): QueryRefusal | null {
    if (depth > QUERY_LIMITS.depth)
      return { path, message: `A filter nests at most ${QUERY_LIMITS.depth} levels.` };
    const branches = branchesOf(f, path);
    if (!branches) return this.conditionRefusal(f as QueryCondition, path, depth, at);
    for (const b of branches) {
      const found = this.refusal(b.child, b.path, depth + 1, at);
      if (found) return found;
    }
    return null;
  }

  conditionRefusal(c: QueryCondition, path: (string | number)[], depth: number, at: QueryScope) {
    this.conditions += 1;
    if (this.conditions > QUERY_LIMITS.conditions)
      return { path, message: `A filter holds at most ${QUERY_LIMITS.conditions} conditions.` };
    const message = conditionProblem(c, at);
    if (message) return { path, message };
    if (c.op !== "matches") return null;
    return this.refusal(c.value as QueryFilter, [...path, "value"], depth + 1, {
      ...at,
      subject: "cases",
    });
  }
}

/**
 * The first reason a tree cannot run, at its path, or null when it can: a field it does not know,
 * an operator its kind does not take, a value of the wrong shape, or a tree too deep or too large.
 */
export const filterRefusal = (filter: QueryFilter, scope: QueryScope): QueryRefusal | null =>
  new Walk().refusal(filter, [], 1, scope);

const units = { D: "day", W: "week", M: "month" } as const;

/** A relative value in words: "30 days ago", "in 1 week", "today". */
function relativeWords(value: string) {
  const parts = parseRelative(value);
  if (!parts) return value;
  if (parts.count === 0) return "today";
  const amount = `${parts.count} ${units[parts.unit]}${parts.count === 1 ? "" : "s"}`;
  return parts.sign === "-" ? `${amount} ago` : `in ${amount}`;
}

/** A day as a chip names it: "17 Sept". */
const dayWords = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );

/** The instant and zone a relative value is counted from, where the caller knows them. */
export interface QueryWhen {
  at: Date;
  timeZone: string;
}

/** A relative value with the day it names: "30 days ago · 15 Sept". */
function relativeWithDay(value: string, when: QueryWhen | undefined) {
  const day = when && resolveRelative(value, when.at, when.timeZone);
  return day ? `${relativeWords(value)} · ${dayWords(day)}` : relativeWords(value);
}

/** "The last 4 weeks" for a span from some time ago to today, with the days it covers. */
function lastWords(pair: readonly unknown[], when: QueryWhen | undefined): string | null {
  const [from, to] = pair;
  const parts = parseRelative(from);
  if (parts?.sign !== "-" || to !== "P0D") return null;
  const one = parts.count === 1;
  const span = `last ${one ? "" : `${parts.count} `}${units[parts.unit]}${one ? "" : "s"}`;
  if (!when) return span;
  const days = [from as string, "P0D"].map(
    (v) => resolveRelative(v, when.at, when.timeZone) as string,
  );
  return `${span} · ${dayWords(days[0] as string)} to ${dayWords(days[1] as string)}`;
}

/**
 * An instant as a chip names it: its day in the Organization's zone ("12 Oct"), with its time where
 * it is not that day's midnight ("11 Oct, 20:00"). A drilled date bucket's range is two local
 * midnights (R2-20). Without a zone, UTC's.
 */
function instantWords(value: string, when: QueryWhen | undefined) {
  const at = new Date(value);
  const timeZone = when?.timeZone ?? "UTC";
  const time = new Date(wallTime(at, timeZone)).toISOString().slice(11, 16);
  const day = dayWords(dayIn(at, timeZone));
  return time === "00:00" ? day : `${day}, ${time}`;
}

const grouped = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 20 });

/** One value as a chip shows it, a name given by `label` where the caller knows one. */
function valueWords(
  field: QueryField,
  v: string | number | boolean,
  label: (v: string) => string,
  when?: QueryWhen,
) {
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return grouped(v);
  if (isRelative(v)) return relativeWithDay(v, when);
  if (field.kind === "instant" && isInstantText(v)) return instantWords(v, when);
  if (field.kind === "person") return personWords(field, v, label);
  return field.kind === "choice" || field.kind === "reference" ? label(v) : v;
}

/** A person's value: "me", a Role's pool by the Role ("Finance role", RL-4), or the person's name. */
function personWords(field: QueryField, v: string, label: (v: string) => string) {
  if (v === "me") return "me";
  const role = field.roles ? roleOfValue(v) : null;
  if (role !== null) return `${role} role`;
  const actor = field.roles ? actorOfValue(v) : null;
  return label(actor ?? v);
}

/** A choice of one value, as Linear says it: "State is Active", "State is not Closed". */
const oneValue: Partial<Record<QueryCondition["op"], string>> = { any_of: "is", none_of: "is not" };

/**
 * A condition in three parts, as a chip shows them ("Amount", "more than", "10,000"), and as one
 * phrase; `label` names an option, a person, a Record, or a Process by its id. Given `when`, a
 * relative date carries the days it names in the Organization's zone ("last 4 weeks · 17 Sept to
 * 15 Oct").
 */
export function conditionWords(
  c: QueryCondition,
  field: QueryField,
  label: (value: string) => string = (v) => v,
  when?: QueryWhen,
): { field: string; op: string; value: string } {
  const v = c.value;
  if (c.op === "between" && Array.isArray(v)) {
    const last = lastWords(v, when);
    if (last) return { field: field.name, op: "in the", value: last };
  }
  const op =
    Array.isArray(v) && v.length === 1
      ? (oneValue[c.op] ?? operatorWords(c.op))
      : operatorWords(c.op);
  let value = "";
  if (c.op === "between" && Array.isArray(v))
    value = `${valueWords(field, v[0] as string, label, when)} and ${valueWords(field, v[1] as string, label, when)}`;
  else if (Array.isArray(v))
    value = listWords(
      v.map((x) => valueWords(field, x as string, label)),
      c.op === "includes_all" ? "and" : "or",
    );
  else if (typeof v === "object" && v !== null) value = "a case filter";
  else if (v !== undefined) value = valueWords(field, v, label, when);
  return { field: field.name, op, value };
}
