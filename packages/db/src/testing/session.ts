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
