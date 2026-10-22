import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { bindSession } from "./bind.ts";
import type { Session } from "./session.ts";

export { databaseTime, poolReadiness, searchScanNote } from "./health.ts";

/**
 * How long one database session may wait or idle (docs/deployment-profiles.md, Database pool), so
 * one stuck lock or transaction cannot stall the whole process: pg's defaults wait for ever. A
 * statement waits at most `lockTimeoutMs` for a row lock and runs at most `statementTimeoutMs`; a
 * transaction left idle past `idleInTransactionMs` is ended by Postgres, releasing its locks; a
 * request waits at most `connectionTimeoutMs` for a client when all `max` are busy. 0 turns one off,
 * as migrations do.
 */
export interface PoolLimits {
  max: number;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
  idleInTransactionMs: number;
  connectionTimeoutMs: number;
}

/**
 * The server's: a command waits 5 s for a Case another holds, as long as a person waits for a
 * button (the API answers 503 to try again); a statement runs 30 s, ten times the slowest read;
 * a transaction idles 5 minutes, the audit package job's longest storage write; 10 s for a client.
 */
export const serverPoolLimits: PoolLimits = {
  max: 10,
  lockTimeoutMs: 5_000,
  statementTimeoutMs: 30_000,
  idleInTransactionMs: 300_000,
  connectionTimeoutMs: 10_000,
};

export function createDb(connectionString: string, limits: Partial<PoolLimits> = {}) {
  const set = { ...serverPoolLimits, ...limits };
  const pool = new Pool({
    connectionString,
    max: set.max,
    connectionTimeoutMillis: set.connectionTimeoutMs,
    // Sent as each session's settings at connect, so every transaction on the pool has them.
    lock_timeout: set.lockTimeoutMs,
    statement_timeout: set.statementTimeoutMs,
    idle_in_transaction_session_timeout: set.idleInTransactionMs,
  });
  pool.on("error", (error) => console.error("idle database client failed", error));
  // pg-pool listens for errors only while a client is idle, so one Postgres ends while a
  // transaction holds it (an idle limit, an administrator, a failover) emitted 'error' with no
  // listener, which ends the process. Every client keeps a listener for life, as graphile-worker's
  // do; the first error is the server's, with its code, and the uncoded close that follows it is not.
  pool.on("connect", (client) =>
    client.on("error", (error) => {
      if (!lostConnection.has(client)) lostConnection.set(client, error);
      console.error("database client failed", error);
    }),
  );
  return { db: drizzle(pool), pool };
}

export type Db = ReturnType<typeof createDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The first error each pooled client emitted, which the transaction it held answers with. */
const lostConnection = new WeakMap<PoolClient, Error>();

/**
 * Runs `fn` in one transaction as `ofrecord_app` with the session applied
 * (docs/tenancy-and-authorization.md, Row-level security); commits on return, rolls back on throw.
 * It holds the client itself, so a transaction whose session Postgres ended answers with the
 * server's error, such as 25P03 for one idle past its limit, which answers 503 to try again.
 * drizzle's own rollback on that dead client fails first, and its "Failed query: rollback" carries
 * no code. A client lost with no server error stays the error drizzle threw.
 */
export async function withSession<T>(
  db: Db,
  session: Session,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const client = await db.$client.connect();
  try {
    return await drizzle(client).transaction(async (tx) => {
      await bindSession(client, session);
      return fn(tx);
    });
  } catch (error) {
    throw lostConnection.get(client) ?? error;
  } finally {
    // pg-pool discards a client that is no longer queryable.
    client.release();
  }
}
