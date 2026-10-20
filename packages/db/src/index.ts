import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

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
  return { db: drizzle(pool), pool };
}

export type Db = ReturnType<typeof createDb>["db"];
