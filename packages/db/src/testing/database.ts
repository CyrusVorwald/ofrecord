import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, afterEach, inject } from "vitest";
import { useDatabase } from "./connect.ts";
import { takeOverlaps, watchOverlappingQueries } from "./one-query.ts";

/**
 * Vitest setup file, run before each test file: clones the migrated template global setup made
 * into a database of the file's own, so no file reads another's rows. Its `afterAll`, registered
 * before the file's, runs after them, and closes the clone to connections, which marks it for
 * global setup's reaper to drop (`setup.ts`): a drop waits on a checkpoint of the whole cluster,
 * eight seconds and more under load, which the file need not wait for.
 */
/**
 * Cancels every statement running on `database` but the caller's, as the cluster's administrator
 * (`adminUrl`), a few times over a second so a runaway test's next statement is caught too. Answers
 * how many it cancelled.
 */
export async function cancelSessions(adminUrl: string, database: string): Promise<number> {
  const name = new URL(database).pathname.slice(1);
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  let cancelled = 0;
  try {
    for (let round = 0; round < 5; round++) {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*) FILTER (WHERE pg_cancel_backend(pid))::int AS n FROM pg_stat_activity
          WHERE datname = $1 AND pid <> pg_backend_pid() AND state = 'active'`,
        [name],
      );
      cancelled += rows[0]?.n ?? 0;
      await sleep(200);
    }
  } finally {
    await client.end();
  }
  return cancelled;
}

watchOverlappingQueries();
// A test that sent a query on a busy client fails, with where it sent it.
afterEach(() => {
  const [first] = takeOverlaps();
  if (first) throw first;
});

const template = inject("templateUrl");
if (template) {
  const url = new URL(template);
  // The run's id, then a file's own: global setup drops this run's clones a cut-off file left.
  const name = `${url.pathname.slice(1)}_${inject("testRun")}${randomBytes(2).toString("hex")}`;
  // The cluster's administrator makes the clone and closes it, on the maintenance database.
  const maintenance = new URL(inject("adminUrl"));
  maintenance.pathname = "/postgres";
  const run = async (statement: string) => {
    const client = new Client({ connectionString: maintenance.href });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await run(`CREATE DATABASE ${name} TEMPLATE ${url.pathname.slice(1)} OWNER ofrecord_owner`);
  // A runaway test left idle in its transaction lets go of its locks: the cancel below reaches only
  // a running statement. A pool from createDb sets its own limit at connect.
  await run(`ALTER DATABASE ${name} SET idle_in_transaction_session_timeout = '10s'`);
  url.pathname = `/${name}`;
  useDatabase(url.href);
  // A failed test, a timed-out one above all, may still be running: its statements are cancelled
  // so they let go of what they lock before the file's next test starts.
  afterEach(async ({ task }) => {
    if (task.result?.state === "fail") await cancelSessions(inject("adminUrl"), url.href);
  });
  afterAll(() => run(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`));
}
