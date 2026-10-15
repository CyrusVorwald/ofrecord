import { operatorsOf, type QueryFilter, type QuerySubject } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import { invalid } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
import { compileFilter, type QueryEnv } from "./compile.ts";
import { coverageOf, type QueryCatalog } from "./index.ts";

/**
 * Per-value counts for a filter menu (docs/api-surface.md, The case query), as Linear's filter
 * search counts "Status › Backlog · 1 issue": each value is the condition a filter would make of
 * it, compiled by the one case query, so a count and the list its filter then shows always agree.
 * Read under the caller's session, so a row they cannot read is not counted, at the list's instant.
 */

/** The kinds whose values a menu lists: a closed set, a person, a Record, or yes or no. */
const countable = new Set(["choice", "person", "reference", "yes_no"]);

/** The condition a value makes: yes or no is that value, anything else is any of it. */
const conditionOf = (field: string, kind: string, value: string): QueryFilter =>
  kind === "yes_no"
    ? { field, op: "is", value: value === "true" }
    : { field, op: "any_of", value: [value] };

const refused = (message: string, at: string) => invalid(message, [{ path: [at], message }]);

/**
 * How many rows of `from` that `where` keeps hold each value of a field, and how many hold none,
 * where the field can be empty; the coverage is the rows `where` keeps.
 */
export async function countValues(
  ctx: OperationContext,
  query: {
    subject: QuerySubject;
    from: SQL;
    where: SQL;
    catalog: QueryCatalog;
    env: QueryEnv;
    asOf: Date | null;
    field: string;
    values: string[];
  },
) {
  const { subject, catalog, env, values } = query;
  const field = catalog.fieldOf(subject, query.field);
  if (field === undefined || field === "ambiguous")
    throw refused(`No field is called ${query.field}.`, "field");
  if (!countable.has(field.kind))
    throw refused(`${field.name} has no list of values to count.`, "field");
  if (field.kind === "yes_no" && values.some((v) => v !== "true" && v !== "false"))
    throw refused(`${field.name} is counted as true or false.`, "values");
  const key = catalog.canonical(query.field);
  const tests = values.map((v) => compileFilter(conditionOf(key, field.kind, v), subject, env));
  const mayBeEmpty = (operatorsOf(field) as readonly string[]).includes("is_empty");
  if (mayBeEmpty) tests.push(compileFilter({ field: key, op: "is_empty" }, subject, env));
  const counts = tests.map(
    (test, i) => sql`count(*) FILTER (WHERE ${test})::int AS ${sql.raw(`v${i}`)}`,
  );
  const row = await exactlyOne<Record<string, number>>(
    ctx.tx,
    sql`SELECT count(*)::int AS total, ${sql.join(counts, sql`, `)} FROM ${query.from} WHERE ${query.where}`,
    "count",
  );
  return {
    field: key,
    items: values.map((value, i) => ({ value, count: row[`v${i}`] ?? 0 })),
    empty: mayBeEmpty ? (row[`v${values.length}`] ?? 0) : null,
    coverage: coverageOf(subject, row.total ?? 0, query.asOf, env.timeZone),
  };
}
