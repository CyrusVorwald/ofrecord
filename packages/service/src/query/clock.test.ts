import { negations, operatorsOf, querySubjects } from "@ofrecord/schemas/query";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { QueryEnv, SqlField } from "./compile.ts";
import { subjectFields } from "./subject-fields.ts";

/**
 * Which built-in fields read the clock (`SqlField.clock`): an Insight's cache key adds the minute
 * for a reading that names one, so a field whose SQL at now reads the instant and does not say so
 * would serve a stale answer.
 */

const dialect = new PgDialect();
const render = (q: SQL) => JSON.stringify(dialect.sqlToQuery(q));

const envAt = (at: Date): QueryEnv => ({
  at,
  asOf: false,
  me: "00000000-0000-7000-8000-000000000000",
  timeZone: "UTC",
  fieldOf: (subject, key) => subjectFields[subject].find((f) => f.key === key),
});

/** A value an operator takes, for rendering a field's own SQL. */
function sample(op: string): unknown {
  if (op === "between") return ["2026-01-01", "2026-02-01"];
  if (["any_of", "none_of", "includes_all"].includes(op))
    return ["00000000-0000-7000-8000-000000000001"];
  if (op === "is" || op === "is_not") return true;
  return "2026-01-01";
}

/** Every piece of SQL a field writes at `env`. */
function sqlOf(field: SqlField, env: QueryEnv): string[] {
  const out: string[] = [];
  if (field.column) out.push(render(field.column(env)));
  if (field.valueSet) {
    const set = field.valueSet(env);
    out.push(render(set.from), render(set.value));
  }
  if (field.custom)
    // A field answers positive operators alone; a negative compiles as NOT of its positive.
    for (const op of operatorsOf(field))
      if (op !== "matches" && !negations[op]) out.push(render(field.custom(op, sample(op), env)));
  return out;
}

describe("fields and the clock", () => {
  const fields = querySubjects.flatMap((subject) =>
    subjectFields[subject].map((field) => ({ subject, field })),
  );

  it("marks every field whose SQL at now reads the instant, and no other", () => {
    const first = envAt(new Date("2026-10-01T12:00:00Z"));
    const later = envAt(new Date("2026-10-09T08:30:00Z"));
    const reading = fields
      .filter(({ field }) => sqlOf(field, first).join() !== sqlOf(field, later).join())
      .map(({ subject, field }) => `${subject}.${field.key}`);
    const marked = fields
      .filter(({ field }) => field.clock === true)
      .map(({ subject, field }) => `${subject}.${field.key}`);
    expect(marked.sort()).toEqual(reading.sort());
  });

  it("reads the instant only as a parameter, never the database's own clock", () => {
    const env = envAt(new Date("2026-10-01T12:00:00Z"));
    for (const { subject, field } of fields)
      for (const text of sqlOf(field, env))
        expect(text, `${subject}.${field.key}`).not.toMatch(
          /\bnow\(\)|current_date|current_timestamp|transaction_timestamp|statement_timestamp|clock_timestamp/i,
        );
  });
});
