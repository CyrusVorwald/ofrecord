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
