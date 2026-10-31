import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { bindSession } from "./bind.ts";
import type { Session } from "./session.ts";

export {
  databaseTime,
  logPoolUse,
  poolBudgetNote,
  poolReadiness,
  searchScanNote,
} from "./health.ts";

/**
 * How long one database transaction may wait or idle (docs/deployment-profiles.md, Database pool),
 * so one stuck lock or transaction cannot stall the whole process: pg's defaults wait for ever. A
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

/**
 * Each pool's limits, which `withSession` sets on every transaction it runs (runtime R3-4). A pool
 * not found here, such as a test's wrapped one, runs with the server's, never with none.
 */
const limitsOf = new WeakMap<Pool, PoolLimits>();

/**
 * The time limits are set at the start of each transaction, in the statement that binds its
 * session (`bindSession`), not sent when a client connects: a transaction-mode pooler (PgBouncer,
 * Cloud SQL's managed pooling) refuses or drops settings sent at connect (runtime R3-4). With
 * `atConnect`, for the migrator alone, which always connects directly and runs outside
 * `withSession`, they are sent at connect as well, so a limit set on the database or the login role
 * never cuts a migration short.
 */
export function createDb(
  connectionString: string,
  limits: Partial<PoolLimits> = {},
  { atConnect = false }: { atConnect?: boolean } = {},
) {
  const set = { ...serverPoolLimits, ...limits };
  const pool = new Pool({
    max: set.max,
    connectionTimeoutMillis: set.connectionTimeoutMs,
    ...(atConnect ? limitsAtConnect(connectionString, set) : { connectionString }),
  });
  limitsOf.set(pool, set);
  // pg-pool listens for errors only while a client is idle, so one Postgres ends while a
  // transaction holds it (an idle limit, an administrator, a failover) emitted 'error' with no
  // listener, which ends the process. Every client keeps a listener for life, as graphile-worker's
  // do, and logs and keeps its first error; a lost client emits a second, the uncoded close. The
  // pool's own listener, which an idle client's error also reaches, only keeps the process alive.
  pool.on("error", () => {});
  pool.on("connect", (client) =>
    client.on("error", (error) => {
      if (lostConnection.has(client)) return;
      lostConnection.set(client, error);
      console.error("database client failed", error);
    }),
  );
  return { db: orm(pool), pool };
}

/**
 * The connection string and the `-c` options that send `limits` at connect. pg sends a limit given
 * as its own option only when it is not 0, and an `options` in the URL replaces one given beside
 * it, so the URL's own options are taken out and sent first, ours after: Postgres keeps the last
 * value given for a setting.
 */
function limitsAtConnect(connectionString: string, limits: PoolLimits) {
  const url = new URL(connectionString);
  const own = url.searchParams.get("options");
  url.searchParams.delete("options");
  const options = [
    ...(own ? [own] : []),
    `-c lock_timeout=${limits.lockTimeoutMs}`,
    `-c statement_timeout=${limits.statementTimeoutMs}`,
    `-c idle_in_transaction_session_timeout=${limits.idleInTransactionMs}`,
  ].join(" ");
  return { connectionString: url.toString(), options };
}

/**
 * The one place a drizzle database is made, over the pool or over the one client a transaction
 * holds, so any option added here reaches both.
 */
const orm = <C extends Pool | PoolClient>(client: C) => drizzle(client);

export type Db = ReturnType<typeof createDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The first error each pooled client emitted. */
const lostConnection = new WeakMap<PoolClient, Error>();

/** The SQLSTATE an error carries, on it or on its cause, as drizzle wraps the driver's. */
const sqlState = (error: unknown): string | undefined => {
  const code = (e: unknown) => (e as { code?: unknown } | undefined)?.code;
  const found = code(error) ?? code((error as { cause?: unknown } | undefined)?.cause);
  return typeof found === "string" && /^[0-9A-Z]{5}$/.test(found) ? found : undefined;
};

/**
 * The session ended while COMMIT was on its way or running, so whether the transaction committed is
 * unknown: never answered as busy, since trying again blind could apply it twice. It carries no
 * SQLSTATE of its own; `serverError` is the error the server ended the session with.
 */
export class CommitOutcomeUnknown extends Error {
  readonly serverError: unknown;
  constructor(serverError: unknown) {
    super(
      "The database connection was lost while the transaction committed; it may have committed.",
    );
    this.name = "CommitOutcomeUnknown";
    this.serverError = serverError;
  }
}

/** One snapshot for every statement, and no writes, as `pg_dump` reads a database. */
const SNAPSHOT = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

/**
 * Runs `fn` in one transaction as `ofrecord_app` with the session applied
 * (docs/tenancy-and-authorization.md, Row-level security); commits on return, rolls back on throw.
 * It holds the client itself, so a transaction whose session Postgres ended answers with the
 * server's error: drizzle's own rollback on the dead client fails first, and its "Failed query:
 * rollback" carries no code. The server's error reaches the client's listener when the session
 * ends between statements, and the failing statement when it ends during one, in `fn`, in a
 * savepoint, or in COMMIT, which `watchFatal` records before drizzle hides it; the first error with
 * a SQLSTATE is thrown, such as 25P03 for a transaction idle past its limit or 57P01 for one an
 * administrator or a failover ended, which certainly rolled back and answer 503 to try again. A session that ends once `fn` has returned and
 * COMMIT is next answers CommitOutcomeUnknown, a 500. A client lost with no server error throws
 * the first error it emitted. With `snapshot`, the transaction is REPEATABLE READ and READ ONLY, so
 * a read in pages sees one state of the database (an export).
 */
export async function withSession<T>(
  db: Db,
  session: Session,
  fn: (tx: Tx) => Promise<T>,
  options: { snapshot?: boolean } = {},
): Promise<T> {
  const client = await db.$client.connect();
  const state: Phase = { now: "open" };
  const watched = watchFatal(client, state);
  let failed: unknown;
  let committing = false;
  try {
    return await orm(watched).transaction(
      async (tx) => {
        await bindSession(
          watched,
          session,
          "ofrecord_app",
          limitsOf.get(db.$client) ?? serverPoolLimits,
        );
        try {
          const result = await fn(tx);
          // Lost before this, the session never saw COMMIT, so it rolled back.
          committing = !lostConnection.has(client);
          return result;
        } catch (error) {
          failed = error;
          throw error;
        } finally {
          // From here only drizzle's own COMMIT or ROLLBACK goes through (runtime audit R3-7).
          state.now = "ending";
        }
      },
      options.snapshot ? SNAPSHOT : undefined,
    );
  } catch (error) {
    const lost = lostConnection.get(client);
    if (!lost) throw error;
    const server = [lost, failed, error].find((e) => sqlState(e) !== undefined) ?? lost;
    throw committing ? new CommitOutcomeUnknown(server) : server;
  } finally {
    state.now = "released";
    // pg-pool discards a client that is no longer queryable, and one released with an error; a
    // client still inside a transaction is never handed to the next checkout.
    client.release(
      client.getTransactionStatus() === "I"
        ? undefined
        : new Error("The client was released inside a transaction."),
    );
  }
}

const LATE_QUERY = "A query was sent after its transaction ended.";

/**
 * Where a transaction is: open to its handler; ending, once the handler settled and only the
 * COMMIT or ROLLBACK drizzle sends may pass; released, its client back with the pool.
 */
type Phase = { now: "open" | "ending" | "released" };

/** Whether a statement is the COMMIT or ROLLBACK that ends the transaction, as drizzle sends it. */
const ends = (query: unknown): boolean => {
  const text = typeof query === "string" ? query : (query as { text?: unknown } | null)?.text;
  return typeof text === "string" && /^\s*(commit|rollback)\s*$/i.test(text);
};

/**
 * `client` with each statement watched: the first error of severity FATAL, the server's own word
 * that it ended the session, is recorded as the client's lost error. A statement in a savepoint, or
 * COMMIT, that the server ended rejects with that error, and drizzle then replaces it with its
 * failed `rollback to savepoint` or rollback, while the client's listener sees only the uncoded
 * close; this reads it at the source, before either. The client itself is left as it was. A
 * statement sent once the handler settled is refused, so a promise the handler did not await never
 * runs in COMMIT's shadow without the session's role, nor in the next checkout's transaction.
 */
function watchFatal(client: PoolClient, state: Phase): PoolClient {
  const query = (...args: unknown[]) => {
    if (state.now === "released" || (state.now === "ending" && !ends(args[0])))
      return Promise.reject(new Error(LATE_QUERY));
    const result = (client.query as (...a: unknown[]) => unknown)(...args);
    if (result instanceof Promise)
      result.catch((error: unknown) => {
        if ((error as { severity?: string })?.severity === "FATAL" && !lostConnection.has(client))
          lostConnection.set(client, error as Error);
      });
    return result;
  };
  return new Proxy(client, {
    get: (target, property) => {
      if (property === "query") return query;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
