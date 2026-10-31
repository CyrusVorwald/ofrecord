import type { Pool } from "pg";

/**
 * What the server's readiness check asks of its pool (docs/deployment-profiles.md, Database pool):
 * whether a trivial query answers within `deadlineMs`, how long it took, and how many requests
 * wait for a client. A pool all of whose clients sit behind one lock answers slow, which `/healthz`
 * alone never noticed.
 */
export async function poolReadiness(
  pool: Pool,
  deadlineMs: number,
): Promise<{ database: "ok" | "slow" | "down"; ms: number; waiting: number }> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"slow">((done) => {
    timer = setTimeout(() => done("slow"), deadlineMs);
  });
  const answered = pool.query("SELECT 1").then(
    () => "ok" as const,
    () => "down" as const,
  );
  const database = await Promise.race([answered, late]);
  clearTimeout(timer);
  return {
    database,
    ms: Math.round(performance.now() - started),
    waiting: pool.waitingCount,
  };
}

/** The database's clock now, as `clock_timestamp()` reads it, which the server's clock follows. */
export async function databaseTime(pool: Pool): Promise<Date> {
  const { rows } = await pool.query<{ at: Date }>("SELECT clock_timestamp() AS at");
  const at = rows[0]?.at;
  if (!at) throw new Error("The database answered no time.");
  return at;
}

/**
 * The line the server logs at start when OfRecord's own search filters by scanning (static review
 * DB-5; docs/deployment-profiles.md, Database): the text match `ts_match_vq` is not marked
 * leakproof, so under row security the planner may not use the Project and words indexes. Correct
 * either way, and the default; null once a database administrator has marked it.
 */
export async function searchScanNote(db: Pick<Pool, "query">): Promise<string | null> {
  const { rows } = await db.query<{ leakproof: boolean }>(
    "SELECT proleakproof AS leakproof FROM pg_proc WHERE oid = 'ts_match_vq(tsvector, tsquery)'::regprocedure",
  );
  return rows[0]?.leakproof
    ? null
    : "search: the text match ts_match_vq is not leakproof, so search filters rows after row security instead of reading its indexes (correct; slower on large Projects). See docs/deployment-profiles.md, Database.";
}

/**
 * The line the server logs at start with its share of the database's connections (runtime R3-2;
 * docs/deployment-profiles.md, Connection budget): the pool, and the event listener's one more.
 */
export const poolBudgetNote = (max: number): string => `database budget: pool ${max} + listener 1`;

/**
 * Writes one JSON line, `database.pool`, every `everyMs` with the pool's sessions open, idle, and
 * requests waiting for one, so an operator can chart the budget in use from the logs; `/readyz`
 * answers ready or not and gives no numbers beyond `waiting`. Answers a function that stops it.
 */
export function logPoolUse(
  pool: Pick<Pool, "totalCount" | "idleCount" | "waitingCount">,
  max: number,
  write: (line: string) => void,
  everyMs = 60_000,
): () => void {
  const timer = setInterval(() => {
    write(
      JSON.stringify({
        at: new Date().toISOString(),
        event: "database.pool",
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
        max,
      }),
    );
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
