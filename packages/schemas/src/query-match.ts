import {
  addDays,
  dayStart,
  type FieldKind,
  isAnd,
  isNot,
  isOr,
  isRelative,
  negations,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
  type QuerySubject,
  resolveRelative,
} from "./query.ts";

/**
 * The case query evaluated over a row in memory (docs/api-surface.md, The case query): the meaning
 * every compiler must keep. The service's SQL is tested against it on random trees, and a browser
 * judges with it whether a changed row still belongs in a list it shows, as Linear's client matches
 * its filter tree against its local store. Plain data, no zod, no I/O.
 */

/** One value a row holds for a field: text, a number, yes or no; instants and dates as ISO text. */
export type QueryScalar = string | number | boolean;

/** A row: each field's values, none when it holds none; a Requirement's or Decision's Case as a row. */
export interface QueryRow {
  [field: string]: readonly QueryScalar[] | QueryRow | undefined;
}

/** What matching needs beside the row: the fields, the reader for "me", and the query's instant. */
export interface MatchContext {
  subject: QuerySubject;
  fieldOf(subject: QuerySubject, key: string): QueryField | undefined;
  me: string;
  /** The query's instant: its `as_of`, else now; relative values count from it. */
  at: Date;
  /** The Organization calendar's zone, where a relative value's day is counted; UTC when absent. */
  timeZone?: string | undefined;
}

/**
 * What a value compares as: an exact value is itself at both ends. A relative value names a day in
 * the zone (`resolveRelative`): a date field compares with that date, and an instant field with
 * the whole day, from its local midnight (`from`) to the next one (`until`), so "after 30 days
 * ago" begins the next day and "between 4 weeks ago and today" ends with today.
 */
export interface ValueBounds {
  from: QueryScalar;
  until: QueryScalar;
  /** Whether `until` is the start of the next day, which an instant must come before. */
  day: boolean;
}

export function boundsOf(
  kind: FieldKind,
  value: QueryScalar,
  at: Date,
  timeZone = "UTC",
): ValueBounds {
  if (!isRelative(value)) return { from: value, until: value, day: false };
  const day = resolveRelative(value, at, timeZone) as string;
  if (kind !== "instant") return { from: day, until: day, day: false };
  return {
    from: dayStart(day, timeZone).toISOString(),
    until: dayStart(addDays(day, 1), timeZone).toISOString(),
    day: true,
  };
}

/** Two values of a kind compared: negative, zero, or positive. */
function compare(kind: FieldKind, a: QueryScalar, b: QueryScalar): number {
  if (kind === "number") return Number(a) - Number(b);
  if (kind === "instant") return Date.parse(String(a)) - Date.parse(String(b));
  const [x, y] = [String(a), String(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Whether a value lies at or after a lower end, and before or at an upper one. */
const atOrAfter = (kind: FieldKind, v: QueryScalar, end: ValueBounds) =>
  compare(kind, v, end.from) >= 0;
const atOrBefore = (kind: FieldKind, v: QueryScalar, end: ValueBounds) =>
  end.day ? compare(kind, v, end.until) < 0 : compare(kind, v, end.until) <= 0;

/** Whether a positive condition holds for a field's values. */
function holds(
  c: QueryCondition,
  field: QueryField,
  values: readonly QueryScalar[],
  ctx: MatchContext,
): boolean {
  const kind = field.kind;
  const ends = (v: unknown) => boundsOf(kind, v as QueryScalar, ctx.at, ctx.timeZone);
  const value = c.value;
  const list = () =>
    (value as readonly QueryScalar[]).map((v) => (v === "me" && kind === "person" ? ctx.me : v));
  switch (c.op) {
    case "is_empty":
      return values.length === 0;
    case "contains": {
      const needle = String(value).toLowerCase();
      return values.some((v) => String(v).toLowerCase().includes(needle));
    }
    case "is":
      return values.some((v) => compare(kind, v, ends(value).from) === 0);
    case "less_than":
    case "before":
      return values.some((v) => compare(kind, v, ends(value).from) < 0);
    case "more_than":
    case "after": {
      const end = ends(value);
      return values.some((v) => !atOrBefore(kind, v, end));
    }
    case "between": {
      const [lo, hi] = (value as readonly QueryScalar[]).map(ends) as [ValueBounds, ValueBounds];
      return values.some((v) => atOrAfter(kind, v, lo) && atOrBefore(kind, v, hi));
    }
    case "any_of": {
      const wanted = new Set(list());
      return values.some((v) => wanted.has(v));
    }
    case "includes_all": {
      const held = new Set(values);
      return list().every((v) => held.has(v));
    }
    default:
      return false;
  }
}

/** Whether one condition holds for a row. */
function conditionMatches(c: QueryCondition, row: QueryRow, ctx: MatchContext): boolean {
  const field = ctx.fieldOf(ctx.subject, c.field);
  if (!field) return false;
  const positive = negations[c.op];
  if (positive) return !conditionMatches({ ...c, op: positive }, row, ctx);
  const held = row[c.field];
  if (c.op === "matches") {
    const inner = held && !Array.isArray(held) ? (held as QueryRow) : {};
    return matches(c.value as QueryFilter, inner, { ...ctx, subject: "cases" });
  }
  return holds(c, field, Array.isArray(held) ? (held as readonly QueryScalar[]) : [], ctx);
}

/**
 * Whether a row meets a filter. AND of none holds and OR of none does not; NOT negates exactly, so
 * every negative operator is the negation of its positive, on a row with no value too.
 */
export function matches(filter: QueryFilter, row: QueryRow, ctx: MatchContext): boolean {
  if (isAnd(filter)) return filter.and.every((f) => matches(f, row, ctx));
  if (isOr(filter)) return filter.or.some((f) => matches(f, row, ctx));
  if (isNot(filter)) return !matches(filter.not, row, ctx);
  return conditionMatches(filter, row, ctx);
}
