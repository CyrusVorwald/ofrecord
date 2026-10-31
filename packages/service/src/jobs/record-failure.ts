import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { cleanError } from "../errors.ts";
import { inSavepoint } from "../registry/context.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { defineJobKind } from "./define.ts";
import type { JobKind } from "./kind.ts";
import type { ClaimedJob } from "./queue.ts";

/**
 * Recording a job that ran out of attempts (DECISIONS.md, recorded and raised) is itself a job,
 * enqueued in the transaction that completes the failed one, so a crash between the two cannot
 * lose the failure (docs/product-principles.md, 2). It writes `job_failed` to the audit log and
 * raises the failure to a person in one transaction, and does nothing when that audit row already
 * exists, so running it again adds nothing. It has no `failure()` of its own: when it runs out of
 * attempts the worker writes the `job_failed` audit itself, as well as it can, and stops.
 */
export const RECORD_JOB_FAILURE_JOB = "record-job-failure";

export const RecordJobFailurePayload = z.object({
  job_id: z.string(),
  job_kind: z.string(),
  attempts: z.int(),
  error: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type RecordJobFailurePayload = z.infer<typeof RecordJobFailurePayload>;

export const recordJobFailureKey = (jobId: string) => `${RECORD_JOB_FAILURE_JOB}:${jobId}`;

/** The failed job as its kind's `failure()` hook reads it. */
export const failedJobOf = (
  job: Omit<ClaimedJob, "payload">,
  p: RecordJobFailurePayload,
): ClaimedJob => ({
  ...job,
  id: p.job_id,
  kind: p.job_kind,
  attempts: p.attempts,
  payload: p.payload,
  key: null,
});

/**
 * Writes a failed job's `job_failed` audit once, with its detail: locks the failed job's row, so
 * two writers take turns and the second finds the audit and answers null; then runs the failed
 * kind's `onFailed` in a savepoint, so its subject records the failure first (such as a Version
 * moving to `failed`) and a throw of it leaves the audit, which names its error as
 * `on_failed_error`. The follow-up below and the worker's last-resort inline audit both write it
 * here; it answers the audit's id.
 */
export async function recordFailureOnce(
  ctx: OperationContext,
  failed: ClaimedJob,
  error: string,
  detail: Record<string, unknown>,
  onFailed: JobKind["onFailed"],
): Promise<string | null> {
  await ctx.tx.execute(sql`SELECT 1 FROM jobs WHERE id = ${failed.id} FOR UPDATE`);
  const recorded = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${failed.id} LIMIT 1`,
  );
  if (recorded) return null;
  let onFailedError: string | undefined;
  if (onFailed) {
    try {
      await inSavepoint(ctx, (inner) => onFailed(inner, failed, error));
    } catch (cause) {
      onFailedError = cleanError(cause);
    }
  }
  return audit(ctx.tx, scopeOf(ctx), {
    kind: "job_failed",
    actorId: ctx.actor.id,
    channel: "system",
    subjectKind: "job",
    subjectId: failed.id,
    detail: onFailedError === undefined ? detail : { ...detail, on_failed_error: onFailedError },
  });
}

export const recordJobFailure = defineJobKind({
  name: RECORD_JOB_FAILURE_JOB,
  failure: null,
  quiet:
    "The worker audits its failure inline: raising it would record a failure about recording one.",
  payload: RecordJobFailurePayload,
  key: (p) => recordJobFailureKey(p.job_id),
  maxAttempts: 3,
  leaseSeconds: 120,
  async handler(ctx, job, worker) {
    const p = job.payload;
    const failed = failedJobOf(job, p);
    const kind = worker.kinds[p.job_kind];
    const auditEventId = await recordFailureOnce(
      ctx,
      failed,
      p.error,
      { kind: p.job_kind, attempts: p.attempts, error: p.error },
      kind?.onFailed,
    );
    if (!auditEventId) return;
    const subject = await kind?.failure?.(ctx, failed);
    if (subject) await worker.deps.raiseFailedJob(ctx, { job: failed, auditEventId, subject });
  },
});
