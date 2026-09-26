import { sql } from "drizzle-orm";
import { type AnyPgColumn, timestamp, uuid } from "drizzle-orm/pg-core";

/** Column helpers shared by every table; conventions in docs/data-model.md. */
export const id = () => uuid("id").primaryKey();
export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
export const archivedAt = () => timestamp("archived_at", { withTimezone: true });
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** `col IN ('a', 'b')` for CHECK constraints; values are trusted literals from this package. */
export const oneOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;

/** A `text[]` holding at least one of `values` and nothing else, for CHECK constraints. */
export const nonEmptySubsetOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`cardinality(${column}) > 0 and ${column} <@ array[${sql.raw(values.map((v) => `'${v}'`).join(", "))}]::text[]`;

export const emptyTextArray = sql`'{}'::text[]`;
export const emptyUuidArray = sql`'{}'::uuid[]`;
export const emptyObject = sql`'{}'::jsonb`;
