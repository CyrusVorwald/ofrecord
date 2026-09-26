import type { Client, PoolClient, QueryResult, QueryResultRow } from "pg";
import type { TableName } from "../grants.ts";
import { type Session, sessionSettings } from "../session.ts";

export type Queryable = Client | PoolClient;
export type { Session };

/** A row to insert, keyed by column. Plain objects are sent as JSON; arrays and dates as pg sends them. */
export type Row = Record<string, unknown>;

/** Sets every setting transaction-locally, as the service does (packages/db/src/session.ts). */
export async function applySession(client: Queryable, session: Session): Promise<void> {
  for (const [name, value] of sessionSettings(session)) {
    await client.query("SELECT set_config($1, $2, true)", [name, value]);
  }
}

const quote = (name: string) => `"${name}"`;

/** One parameterized INSERT of `row` into `table`. */
export function insertStatement(table: TableName, row: Row): { text: string; values: unknown[] } {
  const columns = Object.keys(row);
  const values = columns.map((c) => {
    const v = row[c];
    const json = v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
    return json ? JSON.stringify(v) : v;
  });
  const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
  return {
    text: `INSERT INTO ${quote(table)} (${columns.map(quote).join(", ")}) VALUES (${placeholders})`,
    values,
  };
}

/**
 * Runs `fn` inside a transaction as `role` with `session` applied, then commits or rolls back. The
 * role and settings are transaction-local, so a reused connection cannot leak them.
 */
async function withRole<T>(
  client: Queryable,
  role: string,
  session: Session,
  fn: (client: Queryable) => Promise<T>,
  { commit = true }: { commit?: boolean } = {},
): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query(`SET LOCAL ROLE ${role}`);
    await applySession(client, session);
    const result = await fn(client);
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/** The error a statement run in its own transaction failed with, or null when it succeeded. */
async function failure(
  client: Queryable,
  role: string,
  session: Session,
  text: string,
  values: unknown[],
): Promise<(Error & { code?: string }) | null> {
  try {
    await withRole(client, role, session, (c) => c.query(text, values));
    return null;
  } catch (error) {
    return error as Error & { code?: string };
  }
}

async function sqlState(
  client: Queryable,
  role: string,
  session: Session,
  text: string,
  values: unknown[],
): Promise<string | null> {
  const error = await failure(client, role, session, text, values);
  if (error === null) return null;
  if (!error.code) throw error;
  return error.code;
}

export interface ActingAs {
  /** One statement in its own committed transaction. */
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
  rows<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<T[]>;
  /** The single row a statement returns; fails when it returns none or several. */
  one<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<T>;
  /** The ids of the rows of `table` the session sees. */
  ids(table: TableName): Promise<string[]>;
  /** The SQLSTATE the statement failed with, or null. */
  state(text: string, values?: unknown[]): Promise<string | null>;
  /** The message the statement failed with; fails when it succeeds. */
  error(text: string, values?: unknown[]): Promise<string>;
  /** Inserts one row; the SQLSTATE the insert failed with, or null. */
  insert(table: TableName, row: Row): Promise<string | null>;
  /**
   * `UPDATE table SET sql WHERE id = $1` for one row; `values` bind from `$2`. The SQLSTATE it
   * failed with, or null.
   */
  updater(
    table: TableName,
    id: string,
  ): (sql: string, values?: unknown[]) => Promise<string | null>;
  tx<T>(fn: (client: Queryable) => Promise<T>, options?: { commit?: boolean }): Promise<T>;
}

/** Statements run as `role` with `session` applied, each in its own transaction on `client`. */
export function actingAs(client: Queryable, session: Session, role = "ofrecord_app"): ActingAs {
  const tx: ActingAs["tx"] = (fn, options) => withRole(client, role, session, fn, options);
  const rows = async <T extends QueryResultRow>(text: string, values: unknown[] = []) =>
    (await tx((c) => c.query<T>(text, values))).rows;
  const state = (text: string, values: unknown[] = []) =>
    sqlState(client, role, session, text, values);
  return {
    query: (text, values = []) => tx((c) => c.query(text, values)),
    rows,
    async one<T extends QueryResultRow>(text: string, values: unknown[] = []) {
      const found = await rows<T>(text, values);
      if (found.length !== 1) throw new Error(`expected one row, got ${found.length}: ${text}`);
      return found[0] as T;
    },
    ids: async (table) =>
      (await rows<{ id: string }>(`SELECT id FROM ${quote(table)}`)).map((r) => r.id),
    state,
    async error(text, values = []) {
      const error = await failure(client, role, session, text, values);
      if (error === null) throw new Error(`expected the statement to fail: ${text}`);
      return error.message;
    },
    insert(table, row) {
      const { text, values } = insertStatement(table, row);
      return state(text, values);
    },
    updater:
      (table, id) =>
      (sql, values = []) =>
        state(`UPDATE ${quote(table)} SET ${sql} WHERE id = $1`, [id, ...values]),
    tx,
  };
}
