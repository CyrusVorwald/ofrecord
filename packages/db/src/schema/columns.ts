import { LOWER_UUID } from "@ofrecord/schemas/uuid";
import { type SQL, sql } from "drizzle-orm";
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

/**
 * `values` as quoted literals, `'a', 'b'`, for a CHECK constraint. DDL takes no bind parameters, so
 * `sql.join` of parameters cannot write it; the values are this package's own literals, held to the
 * shape an enum value has, so one that could close the quote fails at load, not in a migration
 * (wave 5 fix phase; db A-2).
 */
export function literals(values: readonly string[]): SQL {
  return sql.raw(quotedList(values));
}

/**
 * An id inside a stored key (an inbox group, a list's key, an unsent text's place), by the one UUID
 * rule the contracts read (`LOWER_UUID`), for a CHECK's regular expression. DDL takes no bind
 * parameters, so it is written raw; Postgres's regular expressions read the same text as
 * JavaScript's, and one that could close the quote fails at load.
 */
export const keyId: SQL = (() => {
  if (/['\\]/.test(LOWER_UUID)) throw new Error("The UUID rule cannot be written into a CHECK.");
  return sql.raw(LOWER_UUID);
})();

/** `literals` as text, for a policy's condition, which is written as a string (policies.ts). */
export function quotedList(values: readonly string[]): string {
  const unsafe = values.find((v) => !/^[a-z0-9_.:-]+( [a-z0-9_.:-]+)*$/.test(v));
  if (unsafe !== undefined) throw new Error(`"${unsafe}" is not a value a CHECK list may hold.`);
  return values.map((v) => `'${v}'`).join(", ");
}

/**
 * A SHA-256 as every stored hash is kept: 64 lowercase hex digits (db A-6). Null passes, so a
 * nullable hash column takes the same check.
 */
export const sha256Hex = (column: AnyPgColumn) => sql`${column} ~ '^[0-9a-f]{64}$'`;

/** A `text[]` holding at least one of `values` and nothing else, for CHECK constraints. */
export const nonEmptySubsetOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`cardinality(${column}) > 0 and ${column} <@ array[${literals(values)}]::text[]`;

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
