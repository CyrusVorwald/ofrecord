import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { afterAll, afterEach, inject } from "vitest";
import { useDatabase } from "./connect.ts";
import { takeOverlaps, watchOverlappingQueries } from "./one-query.ts";

/**
 * Vitest setup file, run before each test file: clones the migrated template global setup made
 * into a database of the file's own, so no file reads another's rows. Its `afterAll`, registered
 * before the file's, runs after them, and drops the clone once every client has closed or been cut.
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
  const name = `${url.pathname.slice(1)}_${randomBytes(4).toString("hex")}`;
  // The drop ends every session on the clone, which only the admin role may do for the others.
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
  url.pathname = `/${name}`;
  useDatabase(url.href);
  // A failed test, a timed-out one above all, may still be running: its statements are cancelled
  // so they let go of what they lock before the file's next test starts.
  afterEach(async ({ task }) => {
    if (task.result?.state === "fail") await cancelSessions(inject("adminUrl"), url.href);
  });
  // Under load the drop can wait on a session still closing; a second try after a pause is enough,
  // and the global teardown sweeps whatever a file leaves.
  afterAll(async () => {
    const drop = `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`;
    await run(drop).catch(() => sleep(2000).then(() => run(drop)));
  }, 120_000);
}
