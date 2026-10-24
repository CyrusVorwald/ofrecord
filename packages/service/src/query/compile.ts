import {
  type FieldKind,
  isAnd,
  isNot,
  isOr,
  negations,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
  type QueryOperator,
  type QuerySubject,
} from "@ofrecord/schemas/query";
import { boundsOf, type QueryScalar, type ValueBounds } from "@ofrecord/schemas/query-match";
import { isRowId } from "@ofrecord/schemas/uuid";
import { type SQL, sql } from "drizzle-orm";
import { containing, textArray, uuidArray } from "../sql.ts";

/**
 * The case query compiled to SQL (docs/api-surface.md, The case query): each condition becomes a
 * predicate over its subject's row, with the meaning `matches` in `@ofrecord/schemas/query-match`
 * gives it, which the property tests hold the two to. A field reads either one column, or the set
 * of values a row holds for it (a subquery), or answers its own operators (`custom`). Every
 * positive predicate is closed over null as false, and every negative operator is NOT of its
 * positive, so a row with no value meets "is none of", as the evaluation says.
 */

/** The instant a query reads, and whether that is an earlier one than now. */
export interface QueryTime {
  /** The query's instant: its `as_of`, else now. */
  at: Date;
  /** Whether the query reads an earlier instant; a field reads its projection only when not. */
  asOf: boolean;
}

/** What compiling a query knows: its instant, and who "me" is. */
export interface QueryEnv extends QueryTime {
  me: string;
  /** The Organization calendar's zone, where a relative date's day is counted. */
  timeZone: string;
  /** The field of a key, for a nested Case filter's subject as well as the query's own. */
  fieldOf(subject: QuerySubject, key: string): SqlField | undefined;
}

/** A field as SQL: one column, a set of values, or its own operators. */
export interface SqlField extends QueryField {
  /** The row's one value, null when it holds none. */
  column?(env: QueryEnv): SQL;
  /** The row's values: the FROM and WHERE of a subquery, and each value's expression. */
  valueSet?(env: QueryEnv): { from: SQL; value: SQL };
  /** Positive operators the field answers itself; the others it does not take. */
  custom?(op: QueryOperator, value: unknown, env: QueryEnv): SQL;
  /** A Case filter over the row's Case: a Requirement's or a Decision's. */
  nested?: QuerySubject;
  /**
   * The one value as the uuid column it is, where `column` reads it as text: "any of" compares in
   * the column's own type, so its index serves the filter.
   */
  uuid?(env: QueryEnv): SQL;
  /**
   * Whether its SQL at now reads the instant, so its rows change with the clock alone, with no
   * write: a reading that names it is read afresh each minute (insights' cache key).
   */
  clock?: true;
}

/** One value as a typed parameter of the field's kind. */
function param(kind: FieldKind, value: QueryScalar): SQL {
  switch (kind) {
    case "number":
      return sql`${value}::numeric`;
    case "instant":
      return sql`${value}::timestamptz`;
    case "yes_no":
      return sql`${value}::boolean`;
    default:
      return sql`${String(value)}::text`;
  }
}

/** A positive operator over one value expression `v`, as `matches` reads it. */
function test(field: SqlField, op: QueryOperator, value: unknown, v: SQL, env: QueryEnv): SQL {
  const ends = (x: unknown) => boundsOf(field.kind, x as QueryScalar, env.at, env.timeZone);
  const from = (end: ValueBounds) => param(field.kind, end.from);
  // At or before an upper end: before the next day's start for a relative day of an instant.
  const upTo = (end: ValueBounds) =>
    end.day
      ? sql`${v} < ${param(field.kind, end.until)}`
      : sql`${v} <= ${param(field.kind, end.until)}`;
  switch (op) {
    case "contains":
      return sql`${v} ILIKE ${containing(String(value))}`;
    case "is":
      return sql`${v} = ${from(ends(value))}`;
    case "less_than":
    case "before":
      return sql`${v} < ${from(ends(value))}`;
    case "more_than":
    case "after":
      return sql`NOT (${upTo(ends(value))})`;
    case "between": {
      const [lo, hi] = (value as [unknown, unknown]).map(ends) as [ValueBounds, ValueBounds];
      return sql`(${v} >= ${from(lo)} AND ${upTo(hi)})`;
    }
    case "any_of":
      return sql`${v}::text = ANY(${textArray(listOf(field, value, env))})`;
    default:
      throw new Error(`The case query has no test ${op}.`);
  }
}

/** A list's values, "me" read as the reader. */
const listOf = (field: QueryField, value: unknown, env: QueryEnv) =>
  (value as string[]).map((v) => (v === "me" && field.kind === "person" ? env.me : v));

/** A positive condition over a field's values. */
function positive(field: SqlField, op: QueryOperator, value: unknown, env: QueryEnv): SQL {
  if (field.custom) return field.custom(op, value, env);
  if (field.uuid && op === "any_of") {
    // A value that is no row's id matches none, so it is left out rather than cast.
    const ids = listOf(field, value, env).filter(isRowId);
    return sql`${field.uuid(env)} = ANY(${uuidArray(ids)})`;
  }
  if (field.column) {
    const v = field.column(env);
    return op === "is_empty" ? sql`${v} IS NULL` : test(field, op, value, v, env);
  }
  const { from, value: v } = (field.valueSet as NonNullable<SqlField["valueSet"]>)(env);
  if (op === "is_empty") return sql`NOT EXISTS (SELECT 1 ${from})`;
  if (op === "includes_all") {
    const wanted = [...new Set(listOf(field, value, env))];
    return sql`(SELECT count(DISTINCT ${v}::text) ${from} AND ${v}::text = ANY(${textArray(wanted)})) = ${wanted.length}`;
  }
  return sql`EXISTS (SELECT 1 ${from} AND ${test(field, op, value, v, env)})`;
}

function condition(c: QueryCondition, subject: QuerySubject, env: QueryEnv): SQL {
  const field = env.fieldOf(subject, c.field);
  if (!field) throw new Error(`The case query has no field ${c.field}; check it first.`);
  const negative = negations[c.op];
  if (negative) return sql`NOT ${condition({ ...c, op: negative }, subject, env)}`;
  if (c.op === "matches") {
    if (!field.nested) throw new Error(`${c.field} holds no filter.`);
    return compileFilter(c.value as QueryFilter, field.nested, env);
  }
  return sql`COALESCE((${positive(field, c.op, c.value, env)}), false)`;
}

/**
 * The predicate a filter makes over its subject's row: AND of none is true, OR of none false, NOT
 * exact. The filter is checked first (`filterRefusal`); one this cannot compile is a bug.
 */
export function compileFilter(filter: QueryFilter, subject: QuerySubject, env: QueryEnv): SQL {
  if (isAnd(filter)) {
    return filter.and.length === 0
      ? sql`true`
      : sql`(${sql.join(
          filter.and.map((f) => compileFilter(f, subject, env)),
          sql` AND `,
        )})`;
  }
  if (isOr(filter)) {
    return filter.or.length === 0
      ? sql`false`
      : sql`(${sql.join(
          filter.or.map((f) => compileFilter(f, subject, env)),
          sql` OR `,
        )})`;
  }
  if (isNot(filter)) return sql`NOT ${compileFilter(filter.not, subject, env)}`;
  return condition(filter, subject, env);
}
