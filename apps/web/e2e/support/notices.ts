import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
/** Where `pg` resolves from: the db package, which depends on it. */
const dbPackage = fileURLToPath(new URL("../../../../packages/db/", import.meta.url));

/**
 * Sends now the comment notices on a case waiting out their five minutes (docs/api-surface.md,
 * Notices), as the clock moving on would: a notice's job runs once its time comes, so its time is
 * moved to now. Run as the database's owner, whom row-level security does not confine.
 */
export async function sendWaitingNotices(databaseUrl: string, caseId: string): Promise<void> {
  const script = `import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("UPDATE jobs SET run_at = now() WHERE kind = 'send-notification' AND completed_at IS NULL AND run_at > now() AND payload->>'notification_id' IN (SELECT id::text FROM notifications WHERE case_id = $1)", [process.env.CASE_ID]);
await client.end();`;
  await run(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: databaseUrl, CASE_ID: caseId },
  });
}
