import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";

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
  /**
   * What the key merges (graphile-worker's job key modes): `unfinished`, the default, any job with it
   * that has not completed; `waiting`, only one not yet claimed, for work that reads the world when it
   * runs, so a job already running, which read it before this change, loses its key and this one
   * queues behind it.
   */
  keyMode?: "unfinished" | "waiting";
  /** Claimed lowest first among due jobs: `PRIORITY.person` when absent. */
  priority?: number;
}

/** Due work a person waits on is claimed before background repair, whatever their times. */
export const PRIORITY = { person: 0, background: 1 } as const;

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
export const enqueue = async (tx: Tx, scope: Scope, job: JobSpec): Promise<string | null> =>
  (await enqueueAll(tx, scope, [job]))[0] ?? null;

/**
 * Inserts jobs in one statement, so a fan-out such as one job per open Case writes a row each
 * without a statement each; answers the ids inserted, less a job whose key has a pending one.
 */
export async function enqueueAll(
  tx: Tx,
  scope: Scope,
  jobs: readonly JobSpec[],
): Promise<string[]> {
  if (jobs.length === 0) return [];
  const each = jobs.map(({ keyMode: _, ...j }) => ({
    ...j,
    id: uuidv7(),
    key: j.key ?? null,
    runAt: j.runAt ?? scope.now,
    priority: j.priority ?? PRIORITY.person,
  }));
  const merging = jobs.flatMap((j) => (j.keyMode === "waiting" && j.key ? [j.key] : []));
  if (merging.length)
    await tx.execute(
      sql`UPDATE jobs SET key = NULL
           WHERE organization_id = ${scope.organizationId} AND key = ANY(${textArray(merging)})
             AND completed_at IS NULL AND locked_at IS NOT NULL`,
    );
  const inserted = await rows<{ id: string }>(
    tx,
    sql`INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, priority, created_by_actor_id)
        SELECT j.id, ${scope.organizationId}::uuid, j.kind, j.payload, j.key, j."runAt", j.priority, ${scope.actorId}::uuid
          FROM jsonb_to_recordset(${jsonb(each)}) AS j(id uuid, kind text, payload jsonb, key text, "runAt" timestamptz, priority smallint)
        ON CONFLICT (organization_id, key) WHERE completed_at IS NULL AND key IS NOT NULL DO NOTHING
        RETURNING id`,
  );
  return inserted.map((r) => r.id);
}

/**
 * Claims up to `limit` due jobs for `workerId` under a worker session, by priority, then by time, as
 * graphile-worker's `getJobs` orders them. `now` comes from the clock port.
 */
export async function claim(
  tx: Tx,
  input: {
    workerId: string;
    now: Date;
    limit?: number;
    kinds?: string[];
    organizations?: readonly string[];
  },
): Promise<ClaimedJob[]> {
  // A kind this worker does not know is left for one that does.
  const kindFilter = input.kinds ? sql`AND kind = ANY(${textArray(input.kinds)})` : sql``;
  const organizationFilter = input.organizations
    ? sql`AND organization_id = ANY(${uuidArray([...input.organizations])})`
    : sql``;
  return rows<ClaimedJob>(
    tx,
    sql`WITH next AS (
          SELECT id FROM jobs
           WHERE completed_at IS NULL AND locked_at IS NULL AND run_at <= ${input.now} ${kindFilter} ${organizationFilter}
           ORDER BY priority, run_at
           LIMIT ${input.limit ?? 1}
           FOR UPDATE SKIP LOCKED
        )
        UPDATE jobs j SET locked_at = ${input.now}, locked_by = ${input.workerId}, attempts = j.attempts + 1
          FROM next WHERE j.id = next.id
        RETURNING j.id, j.organization_id, j.kind, j.payload, j.key, j.run_at, j.attempts, j.created_by_actor_id`,
  );
}

/**
 * Renews the lease of a job still running, as BullMQ renews a job's lock while it works: only the
 * holder can, so a lease already lapsed and settled stays lost. A lease can then be short, and a
 * worker that died is noticed soon after, not at the end of a lease sized for the longest run.
 *
 * `renew`, `complete` and `fail` are each fenced by the attempt as `claim` counted it, a fencing
 * token in Kleppmann's sense: every slot of a worker shares its id, so an attempt whose lease
 * lapsed, and whose job the same worker then claimed again, must not renew, complete or settle the
 * newer attempt when it ends late (service G-1).
 */
export async function renew(
  tx: Tx,
  input: { jobId: string; workerId: string; attempt: number; now: Date },
): Promise<boolean> {
  const renewed = await rows<{ id: string }>(
    tx,
    sql`UPDATE jobs SET locked_at = ${input.now}
         WHERE id = ${input.jobId} AND locked_by = ${input.workerId} AND attempts = ${input.attempt}
           AND completed_at IS NULL RETURNING id`,
  );
  return renewed.length === 1;
}

/** Marks the job done. Only the lease holder's attempt can; a lost lease changes nothing. */
export async function complete(
  tx: Tx,
  input: { jobId: string; workerId: string; attempt: number; now: Date },
): Promise<boolean> {
  const done = await rows<{ id: string }>(
    tx,
    sql`UPDATE jobs SET completed_at = ${input.now}, locked_at = NULL, locked_by = NULL, last_error = NULL
         WHERE id = ${input.jobId} AND locked_by = ${input.workerId} AND attempts = ${input.attempt}
           AND completed_at IS NULL RETURNING id`,
  );
  return done.length === 1;
}

/**
 * Settles an attempt that did not succeed, however it ended: its handler threw, it ran past its
 * time limit, or its worker stopped and the lease lapsed (G-1, as pg-boss fails a job whose
 * heartbeat stopped). Below the attempt limit the job is released to run again after a jittered
 * backoff (pg-boss's formula from 5 seconds: half fixed, half random, capped at an hour), and never
 * before `notBefore`, the wait a provider named; at the limit, or when the failure is `final` (one
 * trying again will not change, `retryOf`), it is completed with its error and the caller records
 * the failure. Only the lease holder's attempt's settle counts; `lapsedBefore` settles a lapsed lease only
 * while it is still older than that, so a holder that renewed meanwhile keeps its job.
 */
export async function fail(
  tx: Tx,
  input: {
    jobId: string;
    workerId: string;
    /** The attempt being settled, as `claim` counted it: a later attempt of the job is not this one's. */
    attempt: number;
    now: Date;
    error: string;
    maxAttempts: number;
    final?: boolean;
    notBefore?: Date;
    lapsedBefore?: Date;
  },
): Promise<"retried" | "failed" | "ignored"> {
  const ends = sql`(${input.final ?? false} OR attempts >= ${input.maxAttempts})`;
  const lapsed = input.lapsedBefore
    ? sql`AND locked_at < ${input.lapsedBefore}::timestamptz`
    : sql``;
  const settled = await rows<{ completed_at: Date | null }>(
    tx,
    sql`UPDATE jobs SET
          last_error = ${input.error},
          locked_at = NULL,
          locked_by = NULL,
          completed_at = CASE WHEN ${ends} THEN ${input.now}::timestamptz ELSE NULL END,
          run_at = CASE WHEN ${ends} THEN run_at
                        ELSE GREATEST(
                          ${input.now}::timestamptz + LEAST(3600, 5 * (2 ^ LEAST(16, attempts) / 2 + 2 ^ LEAST(16, attempts) / 2 * random())) * interval '1 second',
                          ${input.notBefore ?? null}::timestamptz) END
         WHERE id = ${input.jobId} AND locked_by = ${input.workerId} AND attempts = ${input.attempt}
           AND completed_at IS NULL ${lapsed}
         RETURNING completed_at`,
  );
  const row = settled[0];
  if (!row) return "ignored";
  return row.completed_at ? "failed" : "retried";
}

/** A job whose lease lapsed, with the worker that held it. */
export type LapsedJob = ClaimedJob & { locked_by: string };

/**
 * The jobs of `kind` whose lease was last taken or renewed before `before` (`lapsedBefore`): the
 * worker running each stopped. Each is settled as a failed attempt (`fail` with `lapsedBefore`), so a job that kills
 * its worker every time runs out of attempts and its failure is recorded, never run without end.
 */
export function lapsedLeases(tx: Tx, input: { before: Date; kind: string }): Promise<LapsedJob[]> {
  return rows<LapsedJob>(
    tx,
    sql`SELECT id, organization_id, kind, payload, key, run_at, attempts, created_by_actor_id, locked_by
          FROM jobs
         WHERE kind = ${input.kind} AND completed_at IS NULL AND locked_at IS NOT NULL
           AND locked_at < ${input.before}::timestamptz
         ORDER BY locked_at`,
  );
}

/** The instant before which a lease of `leaseSeconds` that was not renewed has lapsed. */
export const lapsedBefore = (input: { now: Date; leaseSeconds: number }) =>
  new Date(input.now.getTime() - input.leaseSeconds * 1000);

/** Deletes succeeded jobs older than `days`; failed jobs are kept. */
export async function retention(tx: Tx, input: { now: Date; days: number }): Promise<number> {
  const deleted = await rows<{ id: string }>(
    tx,
    sql`DELETE FROM jobs WHERE completed_at IS NOT NULL AND last_error IS NULL
          AND completed_at < ${input.now}::timestamptz - make_interval(days => ${input.days}) RETURNING id`,
  );
  return deleted.length;
}
