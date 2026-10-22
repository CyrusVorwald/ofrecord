import { sql } from "drizzle-orm";
import { type AnyPgColumn, customType, timestamp, uuid } from "drizzle-orm/pg-core";

/** Column helpers shared by every table; conventions in docs/data-model.md. */
export const id = () => uuid("id").primaryKey();
export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
export const archivedAt = () => timestamp("archived_at", { withTimezone: true });
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/**
 * A versioned definition's header after its name and slug (a Process, Form, or Policy): its current
 * version, when it was archived and by whom (wave 7, AU-4), and its times.
 */
export const versionedHeader = () => ({
  currentVersionId: uuid("current_version_id"),
  archivedAt: archivedAt(),
  /** Who archived it, with `archived_at`; null while it is not. */
  archivedByActorId: uuid("archived_by_actor_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A `text[]` holding at least one of `values` and nothing else, for CHECK constraints. */
export const nonEmptySubsetOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`cardinality(${column}) > 0 and ${column} <@ array[${sql.raw(values.map((v) => `'${v}'`).join(", "))}]::text[]`;

export const emptyTextArray = sql`'{}'::text[]`;
export const emptyUuidArray = sql`'{}'::uuid[]`;
export const emptyObject = sql`'{}'::jsonb`;

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * A row's words for OfRecord's own search (wave 6, slice K2): an English `tsvector` the database
 * keeps from `source`, read by a GIN index, so search never computes it per row.
 */
export const searchVector = (source: ReturnType<typeof sql>) =>
  tsvector("search_vector").generatedAlwaysAs(sql`to_tsvector('english'::regconfig, ${source})`);
