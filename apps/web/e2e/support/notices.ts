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

/**
 * Runs the hourly daily-summary job now for the Organization, as the next hour would, after
 * forgetting the person's summary for `day`: a rerun on the same day in the same database would
 * otherwise find that day's summary sent and hold what is new for the next. Run as the database's
 * owner, as above; the run schedules the next hour's as the chain does.
 */
export async function sendSummariesNow(
  databaseUrl: string,
  input: { organizationSlug: string; actorId: string; day: string },
): Promise<void> {
  const script = `import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("DELETE FROM notifications WHERE kind = 'digest' AND key = $1", ["digest:" + process.env.ACTOR_ID + ":" + process.env.DAY]);
await client.query("INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id) SELECT gen_random_uuid(), o.id, 'send-digests', '{}', 'send-digests:e2e:' || gen_random_uuid(), now(), o.system_actor_id FROM organizations o WHERE o.slug = $1", [process.env.ORGANIZATION]);
await client.end();`;
  await run(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dbPackage,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      ACTOR_ID: input.actorId,
      DAY: input.day,
      ORGANIZATION: input.organizationSlug,
    },
  });
}

/**
 * Reports the newest sent notice to the approver on a case bounced, as the mail provider's webhook
 * would (docs/api-surface.md, Notices, Delivery failures): the dev profile's Mailpit reports
 * nothing after taking a message, so the recording job is queued for it, keyed as the webhook's
 * would be. Run as the database's owner, as above; answers whether its report is queued or was recorded, so asking again adds nothing.
 */
export async function reportBounce(databaseUrl: string, caseId: string): Promise<boolean> {
  const script = `import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const found = await client.query("INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id) SELECT gen_random_uuid(), n.organization_id, 'record-delivery-failure', jsonb_build_object('notification_id', n.id, 'failure', 'bounced', 'said', 'HardBounce: e2e', 'at', now()), 'record-delivery-failure:' || n.id || ':bounced', now(), o.system_actor_id FROM notifications n JOIN organizations o ON o.id = n.organization_id JOIN actors a ON a.id = n.actor_id WHERE n.case_id = $1 AND a.display_name = 'Ada Approver' AND n.sent_at IS NOT NULL AND n.assignment_id IS NOT NULL ORDER BY n.sent_at DESC LIMIT 1 ON CONFLICT DO NOTHING RETURNING id", [process.env.CASE_ID]);
const queued = await client.query("SELECT 1 FROM jobs j JOIN notifications n ON j.payload->>'notification_id' = n.id::text WHERE j.kind = 'record-delivery-failure' AND n.case_id = $1", [process.env.CASE_ID]);
console.log(found.rowCount + queued.rowCount > 0 ? "1" : "0");
await client.end();`;
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: databaseUrl, CASE_ID: caseId },
  });
  return stdout.trim() === "1";
}
