import type { Client, PoolClient, QueryResult, QueryResultRow } from "pg";
import { type Session, sessionSettings } from "../session.ts";

export type Queryable = Client | PoolClient;
export type { Session };

/** Sets every setting transaction-locally, as the service does (packages/db/src/session.ts). */
export async function applySession(client: Queryable, session: Session): Promise<void> {
  for (const [name, value] of sessionSettings(session)) {
    await client.query("SELECT set_config($1, $2, true)", [name, value]);
  }
}

/**
 * Runs `fn` inside a transaction as `role` with `session` applied, then commits or rolls back. The
 * role and settings are transaction-local, so a reused connection cannot leak them.
 */
export async function withRole<T>(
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

/** Runs one statement in its own transaction and returns the SQLSTATE it failed with, or null. */
export async function sqlState(
  client: Queryable,
  role: string,
  session: Session,
  text: string,
  values: unknown[] = [],
): Promise<string | null> {
  try {
    await withRole(client, role, session, (c) => c.query(text, values));
    return null;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (!code) throw error;
    return code;
  }
}

export async function rows<T extends QueryResultRow>(
  client: Queryable,
  role: string,
  session: Session,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const result: QueryResult<T> = await withRole(client, role, session, (c) =>
    c.query<T>(text, values),
  );
  return result.rows;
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
  /** The SQLSTATE the statement failed with, or null. */
  state(text: string, values?: unknown[]): Promise<string | null>;
  tx<T>(fn: (client: Queryable) => Promise<T>, options?: { commit?: boolean }): Promise<T>;
}

/** The helpers above bound to one client, session, and role. */
export function actingAs(client: Queryable, session: Session, role = "ofrecord_app"): ActingAs {
  return {
    query: (text, values = []) => withRole(client, role, session, (c) => c.query(text, values)),
    rows: (text, values = []) => rows(client, role, session, text, values),
    async one<T extends QueryResultRow>(text: string, values: unknown[] = []) {
      const found = await rows<T>(client, role, session, text, values);
      if (found.length !== 1) throw new Error(`expected one row, got ${found.length}: ${text}`);
      return found[0] as T;
    },
    state: (text, values = []) => sqlState(client, role, session, text, values),
    tx: (fn, options) => withRole(client, role, session, fn, options),
  };
}
