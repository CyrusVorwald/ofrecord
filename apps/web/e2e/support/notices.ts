import pg from "pg";

/**
 * Runs `text` against the browser tests' database as its owner, whom row-level security does not
 * confine, on a connection of its own, and answers its rows.
 */
async function asOwner<Row extends pg.QueryResultRow = pg.QueryResultRow>(
  databaseUrl: string,
  text: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<Row>> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await client.query<Row>(text, params);
  } finally {
    await client.end();
  }
}

/**
 * Sends now the comment notices on a case waiting out their five minutes (docs/api-surface.md,
 * Notices), as the clock moving on would: a notice's job runs once its time comes, so its time is
 * moved to now. Run as the database's owner (`asOwner`).
 */
export async function sendWaitingNotices(databaseUrl: string, caseId: string): Promise<void> {
  await asOwner(
    databaseUrl,
    "UPDATE jobs SET run_at = now() WHERE kind = 'send-notification' AND completed_at IS NULL AND run_at > now() AND payload->>'notification_id' IN (SELECT id::text FROM notifications WHERE case_id = $1)",
    [caseId],
  );
}

/**
 * Runs the hourly daily-summary job now for the Organization, for the hour `slot` names, as its
 * chain would, after forgetting the person's summary for `day`: a rerun on the same day in the
 * same database would otherwise find that day's summary sent and hold what is new for the next.
 * Run as the database's owner, as above; the run schedules the next hour's as the chain does.
 */
export async function sendSummariesNow(
  databaseUrl: string,
  input: { organizationSlug: string; actorId: string; day: string; slot: string },
): Promise<void> {
  await asOwner(databaseUrl, "DELETE FROM notifications WHERE kind = 'digest' AND key = $1", [
    `digest:${input.actorId}:${input.day}`,
  ]);
  await asOwner(
    databaseUrl,
    "INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id) SELECT gen_random_uuid(), o.id, 'send-digests', jsonb_build_object('slot', $2::text), 'send-digests:e2e:' || gen_random_uuid(), now(), o.system_actor_id FROM organizations o WHERE o.slug = $1",
    [input.organizationSlug, input.slot],
  );
}

/**
 * Reports the newest sent notice to the approver on a case bounced, as the mail provider's webhook
 * would (docs/api-surface.md, Notices, Delivery failures): the dev profile's Mailpit reports
 * nothing after taking a message, so the recording job is queued for it, keyed as the webhook's
 * would be, and a hard bounce, so `permanent` as the job's payload requires. Run as the database's
 * owner, as above; answers whether its report is queued or was recorded, so asking again adds
 * nothing.
 */
export async function reportBounce(databaseUrl: string, caseId: string): Promise<boolean> {
  const found = await asOwner(
    databaseUrl,
    "INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id) SELECT gen_random_uuid(), n.organization_id, 'record-delivery-failure', jsonb_build_object('notification_id', n.id, 'failure', 'bounced', 'permanent', true, 'said', 'HardBounce: e2e', 'at', now()), 'record-delivery-failure:' || n.id || ':bounced', now(), o.system_actor_id FROM notifications n JOIN organizations o ON o.id = n.organization_id JOIN actors a ON a.id = n.actor_id WHERE n.case_id = $1 AND a.display_name = 'Ada Approver' AND n.sent_at IS NOT NULL AND n.assignment_id IS NOT NULL ORDER BY n.sent_at DESC LIMIT 1 ON CONFLICT DO NOTHING RETURNING id",
    [caseId],
  );
  const queued = await asOwner(
    databaseUrl,
    "SELECT 1 FROM jobs j JOIN notifications n ON j.payload->>'notification_id' = n.id::text WHERE j.kind = 'record-delivery-failure' AND n.case_id = $1",
    [caseId],
  );
  return (found.rowCount ?? 0) + (queued.rowCount ?? 0) > 0;
}

/**
 * Clears the failing standing of the address a case's bounced notice went to, as a corrected or
 * verified address does, so the notice may go again now. Run as the database's owner.
 */
export async function clearBouncedAddress(databaseUrl: string, caseId: string): Promise<void> {
  await asOwner(
    databaseUrl,
    "UPDATE email_addresses e SET cleared_at = now(), cleared_by_actor_id = df.actor_id FROM delivery_failures df JOIN members m ON m.actor_id = df.actor_id WHERE df.case_id = $1 AND lower(e.address) = lower(m.email) AND e.organization_id = df.organization_id",
    [caseId],
  );
}

/**
 * Writes now an automatic reminder to Ada Approver on each open assignment of the cases, as the
 * reminder job would once its days had passed (wave 7, IW-2): recorded as the System, its email
 * already dropped, so only the Inbox shows it. Run as the database's owner, as above.
 */
export async function remindApproverNow(databaseUrl: string, caseIds: string[]): Promise<void> {
  await asOwner(
    databaseUrl,
    "INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, send_after, dropped_at, drop_reason, detail, created_by_actor_id) SELECT gen_random_uuid(), a.organization_id, a.project_id, a.case_id, a.id, p.id, 'reminder', 'reminder:' || a.id || ':' || p.id || ':e2e:' || gen_random_uuid(), now(), now(), 'read', '{\"number\": 1, \"max\": 3}', o.system_actor_id FROM assignments a JOIN organizations o ON o.id = a.organization_id JOIN actors p ON p.organization_id = a.organization_id AND p.display_name = 'Ada Approver' WHERE a.case_id = ANY($1::uuid[]) AND a.status = 'open'",
    [caseIds],
  );
}

/**
 * Brings a person's reminder about a case to now (wave 7, IW-7), as its hour passing would: the
 * reminder is moved to a second ago and a job for that time queued now, as setting it then would
 * have; the job for its old time finds it moved and does nothing. Run as the database's owner.
 */
export async function reminderDueNow(databaseUrl: string, caseId: string): Promise<void> {
  const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 1000).toISOString();
  await asOwner(databaseUrl, "UPDATE case_reminders SET remind_at = $2 WHERE case_id = $1", [
    caseId,
    at,
  ]);
  await asOwner(
    databaseUrl,
    "INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id) SELECT gen_random_uuid(), r.organization_id, 'self-reminder', jsonb_build_object('actor_id', r.actor_id, 'case_id', r.case_id, 'at', $2::text), 'self-reminder:' || r.actor_id || ':' || r.case_id || ':' || $2, now(), o.system_actor_id FROM case_reminders r JOIN organizations o ON o.id = r.organization_id WHERE r.case_id = $1",
    [caseId, at],
  );
}

/**
 * Frees `domain` from whichever organization an earlier run left holding it (owner, 22 October:
 * a verified join domain belongs to one organization), as the database's owner.
 */
export async function releaseJoinDomain(databaseUrl: string, domain: string): Promise<void> {
  await asOwner(databaseUrl, "DELETE FROM join_domains WHERE domain = $1", [domain]);
}
