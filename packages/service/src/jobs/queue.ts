import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray } from "../sql.ts";

/**
 * The Postgres job queue (ADR 0004; DECISIONS.md, pg-boss and graphile-worker as references).
 * A job is enqueued inside the caller's transaction, so it exists exactly when the change does;
 * claimed with a skip-locked lease; settled only by the worker holding the lease; retried with a
 * jittered backoff; and completed with its error when its attempts run out.
 */
export interface JobSpec {
  kind: string;
  payload: Record<string, unknown>;
  /** When the job may run; now when absent. */
  runAt?: Date;
  /** Dedupes identical pending work per Organization. */
  key?: string;
}

export interface ClaimedJob {
  id: string;
  organization_id: string;
  kind: string;
  payload: Record<string, unknown>;
  key: string | null;
  run_at: Date;
  attempts: number;
  created_by_actor_id: string;
}

/** Inserts the job in the caller's transaction; returns null when the key already has a pending job. */
export async function enqueue(
  tx: Tx,
  scope: { organizationId: string; by: string; now: Date },
  job: JobSpec,
): Promise<string | null> {
  const id = uuidv7();
  const inserted = await rows<{ id: string }>(
    tx,
    sql`INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${job.kind}, ${jsonb(job.payload)}, ${job.key ?? null}, ${job.runAt ?? scope.now}, ${scope.by})
        ON CONFLICT (organization_id, key) WHERE completed_at IS NULL AND key IS NOT NULL DO NOTHING
        RETURNING id`,
  );
  if (inserted.length)
    await tx.execute(sql`SELECT pg_notify(${JOBS_CHANNEL}, ${scope.organizationId})`);
  return inserted[0]?.id ?? null;
}

export const JOBS_CHANNEL = "ofrecord_jobs";

/** Claims up to `limit` due jobs for `workerId` under a worker session. `now` comes from the clock port. */
export async function claim(
  tx: Tx,
  input: { workerId: string; now: Date; limit?: number; kinds?: string[] },
): Promise<ClaimedJob[]> {
  // A kind this worker does not know is left for one that does.
  const kindFilter = input.kinds ? sql`AND kind = ANY(${textArray(input.kinds)})` : sql``;
  return rows<ClaimedJob>(
    tx,
    sql`WITH next AS (
          SELECT id FROM jobs
           WHERE completed_at IS NULL AND locked_at IS NULL AND run_at <= ${input.now} ${kindFilter}
           ORDER BY run_at
           LIMIT ${input.limit ?? 1}
           FOR UPDATE SKIP LOCKED
        )
        UPDATE jobs j SET locked_at = ${input.now}, locked_by = ${input.workerId}, attempts = j.attempts + 1
          FROM next WHERE j.id = next.id
        RETURNING j.id, j.organization_id, j.kind, j.payload, j.key, j.run_at, j.attempts, j.created_by_actor_id`,
  );
}

/** Marks the job done. Only the lease holder can; a lost lease changes nothing. */
export async function complete(
  tx: Tx,
  input: { jobId: string; workerId: string; now: Date },
): Promise<boolean> {
  const done = await rows<{ id: string }>(
    tx,
    sql`UPDATE jobs SET completed_at = ${input.now}, locked_at = NULL, locked_by = NULL, last_error = NULL
         WHERE id = ${input.jobId} AND locked_by = ${input.workerId} AND completed_at IS NULL RETURNING id`,
  );
  return done.length === 1;
}

/**
 * Records a failure. Below the attempt limit the job is released to run again after a jittered
 * backoff (pg-boss's formula: half fixed, half random, capped); at the limit it is completed with
 * its error and the caller records the failure in the audit log.
 */
export async function fail(
  tx: Tx,
  input: {
    jobId: string;
    workerId: string;
    now: Date;
    error: string;
    maxAttempts: number;
    baseDelaySeconds?: number;
    maxDelaySeconds?: number;
  },
): Promise<"retried" | "failed" | "ignored"> {
  const base = input.baseDelaySeconds ?? 5;
  const cap = input.maxDelaySeconds ?? 3600;
  const settled = await rows<{ attempts: number; completed_at: Date | null }>(
    tx,
    sql`UPDATE jobs SET
          last_error = ${input.error},
          locked_at = NULL,
          locked_by = NULL,
          completed_at = CASE WHEN attempts >= ${input.maxAttempts} THEN ${input.now}::timestamptz ELSE NULL END,
          run_at = CASE WHEN attempts >= ${input.maxAttempts} THEN run_at
                        ELSE ${input.now}::timestamptz + LEAST(${cap}::float8, ${base}::float8 * (2 ^ LEAST(16, attempts) / 2 + 2 ^ LEAST(16, attempts) / 2 * random())) * interval '1 second' END
         WHERE id = ${input.jobId} AND locked_by = ${input.workerId} AND completed_at IS NULL
         RETURNING attempts, completed_at`,
  );
  const row = settled[0];
  if (!row) return "ignored";
  return row.completed_at ? "failed" : "retried";
}

/** Releases leases older than `leaseSeconds`, for one kind or for every kind; the reclaimed jobs run again. */
export async function reclaim(
  tx: Tx,
  input: { now: Date; leaseSeconds: number; kind?: string },
): Promise<number> {
  const kindFilter = input.kind ? sql`AND kind = ${input.kind}` : sql``;
  const released = await rows<{ id: string }>(
    tx,
    sql`UPDATE jobs SET locked_at = NULL, locked_by = NULL, run_at = GREATEST(run_at, ${input.now}::timestamptz)
         WHERE completed_at IS NULL AND locked_at IS NOT NULL AND locked_at < ${input.now}::timestamptz - make_interval(secs => ${input.leaseSeconds}) ${kindFilter}
         RETURNING id`,
  );
  return released.length;
}

/** Deletes succeeded jobs older than `days`; failed jobs are kept. */
export async function retention(tx: Tx, input: { now: Date; days: number }): Promise<number> {
  const deleted = await rows<{ id: string }>(
    tx,
    sql`DELETE FROM jobs WHERE completed_at IS NOT NULL AND last_error IS NULL
          AND completed_at < ${input.now}::timestamptz - make_interval(days => ${input.days}) RETURNING id`,
  );
  return deleted.length;
}

export async function jobById(tx: Tx, id: string) {
  return one<
    ClaimedJob & {
      locked_at: Date | null;
      locked_by: string | null;
      last_error: string | null;
      completed_at: Date | null;
    }
  >(
    tx,
    sql`SELECT id, organization_id, kind, payload, key, run_at, attempts, created_by_actor_id, locked_at, locked_by, last_error, completed_at FROM jobs WHERE id = ${id}`,
  );
}
