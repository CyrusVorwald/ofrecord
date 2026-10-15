import {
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
}

/** A relative value as its date (`YYYY-MM-DD`, in UTC) or instant (ISO) from `at`. */
export function resolvedValue(kind: FieldKind, value: QueryScalar, at: Date): QueryScalar {
  if (!isRelative(value)) return value;
  const when = resolveRelative(value, at) as Date;
  return kind === "date" ? when.toISOString().slice(0, 10) : when.toISOString();
}

/** Two values of a kind compared: negative, zero, or positive. */
function compare(kind: FieldKind, a: QueryScalar, b: QueryScalar): number {
  if (kind === "number") return Number(a) - Number(b);
  if (kind === "instant") return Date.parse(String(a)) - Date.parse(String(b));
  const [x, y] = [String(a), String(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Whether a positive condition holds for a field's values. */
function holds(
  c: QueryCondition,
  field: QueryField,
  values: readonly QueryScalar[],
  ctx: MatchContext,
): boolean {
  const at = (v: QueryScalar) => resolvedValue(field.kind, v, ctx.at);
  const value = c.value;
  const list = () =>
    (value as readonly QueryScalar[]).map((v) =>
      v === "me" && field.kind === "person" ? ctx.me : v,
    );
  switch (c.op) {
    case "is_empty":
      return values.length === 0;
    case "contains": {
      const needle = String(value).toLowerCase();
      return values.some((v) => String(v).toLowerCase().includes(needle));
    }
    case "is":
      return values.some((v) => compare(field.kind, v, at(value as QueryScalar)) === 0);
    case "less_than":
    case "before":
      return values.some((v) => compare(field.kind, v, at(value as QueryScalar)) < 0);
    case "more_than":
    case "after":
      return values.some((v) => compare(field.kind, v, at(value as QueryScalar)) > 0);
    case "between": {
      const [lo, hi] = (value as readonly QueryScalar[]).map(at) as [QueryScalar, QueryScalar];
      return values.some((v) => compare(field.kind, v, lo) >= 0 && compare(field.kind, v, hi) <= 0);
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
