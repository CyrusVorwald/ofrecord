import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { raiseFailedJob } from "../notifications/raise.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import type { ClaimedJob } from "./queue.ts";
import { cleanError, type JobKind } from "./worker.ts";

/**
 * Recording a job that ran out of attempts (DECISIONS.md, recorded and raised) is itself a job,
 * enqueued in the transaction that completes the failed one, so a crash between the two cannot
 * lose the failure (docs/product-principles.md, 2). It writes `job_failed` to the audit log and
 * raises the failure to a person in one transaction, and does nothing when that audit row already
 * exists, so running it again adds nothing. First the failed kind's `onFailed` records the failure
 * on its own subject, such as a Version moving to `failed`, in a savepoint: when it throws, its
 * work is undone and its error goes into the audit's `on_failed_error` and onto the error raised,
 * and the audit and the raise still happen. It locks the failed job's row first, so two runs at once
 * take turns and the second finds the audit. It has no `failure()` of its own: when it runs out of
 * attempts the worker writes the `job_failed` audit itself, as well as it can, and stops.
 */
export const RECORD_JOB_FAILURE_JOB = "record-job-failure";

export interface RecordJobFailurePayload {
  job_id: string;
  job_kind: string;
  attempts: number;
  error: string;
  payload: Record<string, unknown>;
}

export const recordJobFailureKey = (jobId: string) => `${RECORD_JOB_FAILURE_JOB}:${jobId}`;

/** The failed job as its kind's `failure()` hook reads it. */
export const failedJobOf = (job: ClaimedJob, p: RecordJobFailurePayload): ClaimedJob => ({
  ...job,
  id: p.job_id,
  kind: p.job_kind,
  attempts: p.attempts,
  payload: p.payload,
  key: null,
});

export const recordJobFailure: JobKind = {
  maxAttempts: 3,
  leaseSeconds: 120,
  async handler(ctx, job, worker) {
    const p = job.payload as unknown as RecordJobFailurePayload;
    // Two runs of a follow-up for one job wait for each other here, so the second sees the audit.
    await ctx.tx.execute(sql`SELECT 1 FROM jobs WHERE id = ${p.job_id} FOR UPDATE`);
    const recorded = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${p.job_id} LIMIT 1`,
    );
    if (recorded) return;
    const failed = failedJobOf(job, p);
    const kind = worker.kinds[p.job_kind];
    // The job's own subject records the failure first, so the notice reads the state it left.
    let onFailedError: string | undefined;
    const onFailed = kind?.onFailed;
    if (onFailed) {
      try {
        await ctx.tx.transaction((inner) => onFailed({ ...ctx, tx: inner }, failed, p.error));
      } catch (cause) {
        onFailedError = cleanError(cause);
      }
    }
    const auditEventId = await audit(ctx.tx, scopeOf(ctx), {
      kind: "job_failed",
      actorId: ctx.actor.id,
      channel: "system",
      subjectKind: "job",
      subjectId: p.job_id,
      detail: {
        kind: p.job_kind,
        attempts: p.attempts,
        error: p.error,
        ...(onFailedError === undefined ? {} : { on_failed_error: onFailedError }),
      },
    });
    const error =
      onFailedError === undefined
        ? p.error
        : `${p.error} Recording the failure on its subject also failed: ${onFailedError}`;
    const subject = await kind?.failure?.(ctx, failed);
    if (subject) await raiseFailedJob(ctx, { job: failed, auditEventId, error, subject });
  },
};
