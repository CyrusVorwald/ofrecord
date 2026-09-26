import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { purgeExpiredMagicLinks } from "../auth/magic-links.ts";
import { purgeExpiredSessions } from "../auth/sessions.ts";
import type { FailedJobSubject } from "../notifications/raise.ts";
import { systemPermissions } from "../permissions.ts";
import type { OperationContext, ServiceDefaults } from "../registry/definition.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { type ClaimedJob, claim, complete, enqueue, fail, reclaim, retention } from "./queue.ts";
import {
  RECORD_JOB_FAILURE_JOB,
  type RecordJobFailurePayload,
  recordJobFailure,
  recordJobFailureKey,
} from "./record-failure.ts";

/**
 * The worker (docs/tenancy-and-authorization.md, `app.worker`): claims and settles jobs across
 * Organizations under the worker session, and runs each job's handler under a bound session as the
 * job's Organization's system Actor, since the worker session sees no tenant row. It claims only
 * the kinds it knows, so a rolling deploy never fails a newer kind.
 */
export interface JobKind {
  /** `worker.kinds` is every kind the running worker knows, for a job about another job. */
  handler(ctx: OperationContext, job: ClaimedJob, worker: WorkerView): Promise<void>;
  maxAttempts: number;
  leaseSeconds: number;
  /**
   * What a job that ran out of attempts was for, so it can be raised to a person (notifications/
   * raise.ts); absent or null when the failure is only audited, as for sending a notice.
   */
  failure?(ctx: OperationContext, job: ClaimedJob): Promise<FailedJobSubject | null>;
}

/**
 * A failure's message as it is stored: without the NUL character, which `text` and `jsonb`
 * refuse, and cut to a length the audit log and the job row can hold.
 */
export const ERROR_TEXT_LIMIT = 2000;
export function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll("\u0000", "").slice(0, ERROR_TEXT_LIMIT);
}

/** What a handler may know of the worker running it. */
export interface WorkerView {
  kinds: Readonly<Record<string, JobKind>>;
}

export interface WorkerOptions {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
  /** The public origin emailed links point at. */
  publicUrl: string;
  kinds: Record<string, JobKind>;
  id?: string;
  pollMs?: number;
  concurrency?: number;
  /** How often maintenance runs; default one minute. */
  maintenanceMs?: number;
  retentionDays?: number;
}

export interface Worker {
  readonly id: string;
  /** Claims and runs up to `concurrency` due jobs once; returns how many ran. */
  runOnce(): Promise<number>;
  /** Reclaims expired leases per kind, deletes old succeeded jobs, expired idempotency keys, sessions, and emailed links. One instance at a time. */
  maintenance(): Promise<{
    reclaimed: number;
    deleted: number;
    keys: number;
    sessions: number;
    magicLinks: number;
  } | null>;
  start(): void;
  /** Stops claiming and waits for in-flight jobs; never rejects. */
  stop(): Promise<void>;
}

export function createWorker(options: WorkerOptions): Worker {
  const id = options.id ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const pollMs = options.pollMs ?? 2000;
  const concurrency = options.concurrency ?? 4;
  // Recording a failure is built in: every worker can record the failures it causes.
  const known: Record<string, JobKind> = {
    [RECORD_JOB_FAILURE_JOB]: recordJobFailure,
    ...options.kinds,
  };
  const view: WorkerView = { kinds: known };
  const kinds = Object.keys(known);
  let running = false;
  let inFlight: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let maintenanceTimer: NodeJS.Timeout | undefined;

  const systemActorOf = (organizationId: string) =>
    withSession(options.db, { organizationId }, (tx) =>
      one<{ system_actor_id: string; display_name: string }>(
        tx,
        sql`SELECT o.system_actor_id, a.display_name FROM organizations o JOIN actors a ON a.id = o.system_actor_id WHERE o.id = ${organizationId}`,
      ),
    );

  type System = { system_actor_id: string; display_name: string };

  /** A handler's context: the job's Organization, as its system Actor, holding every permission. */
  const contextFor = (tx: Tx, organizationId: string, system: System, now: Date) => {
    const permissions = systemPermissions();
    const ctx: OperationContext = {
      session: { organizationId, actorId: system.system_actor_id },
      actor: { id: system.system_actor_id, kind: "system", displayName: system.display_name },
      channel: "system",
      tx,
      now,
      clock: options.clock,
      ports: options.ports,
      defaults: options.defaults,
      publicUrl: options.publicUrl,
      permissions,
      require: permissions.require,
      afterCommit: () => {},
      onRollback: () => {},
    };
    return ctx;
  };

  async function runJob(job: ClaimedJob): Promise<void> {
    const now = options.clock.now();
    const kind = known[job.kind];
    let failure: string | undefined;
    try {
      if (!kind) throw new Error(`No handler is registered for jobs of kind ${job.kind}.`);
      const system = await systemActorOf(job.organization_id);
      if (!system) throw new Error("The job's organization was not found.");
      const session = { organizationId: job.organization_id, actorId: system.system_actor_id };
      await withSession(options.db, session, (tx) =>
        kind.handler(contextFor(tx, job.organization_id, system, now), job, view),
      );
    } catch (error) {
      failure = cleanError(error);
    }
    try {
      if (failure === undefined) {
        await withSession(options.db, { worker: true }, (tx) =>
          complete(tx, { jobId: job.id, workerId: id, now: options.clock.now() }),
        );
        return;
      }
      await settleFailure(job, kind, failure);
    } catch {
      // Settling failed; the lease expires and the job runs again.
    }
  }

  /**
   * Settles a failed attempt. When the attempts ran out, the follow-up that records the failure is
   * enqueued in the same transaction that completes the job, so nothing fails silently
   * (docs/product-principles.md, 2) even if the process dies right after. The transaction holds
   * the worker session, which settles the job, and the job's Organization's system Actor, which
   * the `jobs` insert policy requires. A follow-up that itself ran out is audited here, as well as
   * this worker can, and nothing more is enqueued.
   *
   * If that transaction fails, the job is settled alone under the worker session and a job that
   * ran out is audited inline, so an error that repeats every time (a follow-up that cannot be
   * written) cannot run the job again without end.
   */
  async function settleFailure(
    job: ClaimedJob,
    kind: JobKind | undefined,
    error: string,
  ): Promise<void> {
    const system = await systemActorOf(job.organization_id);
    const maxAttempts = kind?.maxAttempts ?? 1;
    let outcome: Awaited<ReturnType<typeof fail>>;
    let settleError: string | undefined;
    try {
      outcome = await settleWithFollowUp(job, system, maxAttempts, error);
    } catch (cause) {
      settleError = cleanError(cause);
      outcome = await withSession(options.db, { worker: true }, (tx) =>
        fail(tx, { jobId: job.id, workerId: id, now: options.clock.now(), error, maxAttempts }),
      );
    }
    if (outcome !== "failed" || !system) return;
    if (job.kind === RECORD_JOB_FAILURE_JOB) {
      const p = job.payload as unknown as RecordJobFailurePayload;
      await auditInline(job.organization_id, system, p.job_id, {
        kind: p.job_kind,
        attempts: p.attempts,
        error: p.error,
        record_job_id: job.id,
        record_error: error,
      });
    } else if (settleError !== undefined) {
      await auditInline(job.organization_id, system, job.id, {
        kind: job.kind,
        attempts: job.attempts,
        error,
        record_error: settleError,
      });
    }
  }

  /** Settles the job and, when its attempts ran out, enqueues the follow-up, in one transaction. */
  async function settleWithFollowUp(
    job: ClaimedJob,
    system: System | undefined,
    maxAttempts: number,
    error: string,
  ) {
    const session = system
      ? { worker: true, organizationId: job.organization_id, actorId: system.system_actor_id }
      : { worker: true };
    return withSession(options.db, session, async (tx) => {
      const settled = await fail(tx, {
        jobId: job.id,
        workerId: id,
        now: options.clock.now(),
        error,
        maxAttempts,
      });
      if (settled === "failed" && system && job.kind !== RECORD_JOB_FAILURE_JOB) {
        const payload: RecordJobFailurePayload = {
          job_id: job.id,
          job_kind: job.kind,
          attempts: job.attempts,
          error,
          payload: job.payload,
        };
        await enqueue(
          tx,
          {
            organizationId: job.organization_id,
            actorId: system.system_actor_id,
            now: options.clock.now(),
          },
          {
            kind: RECORD_JOB_FAILURE_JOB,
            payload: payload as unknown as Record<string, unknown>,
            key: recordJobFailureKey(job.id),
          },
        );
      }
      return settled;
    });
  }

  /**
   * The last resort when a failure cannot be recorded by the follow-up: the failed job's
   * `job_failed` audit, written inline once, and nothing raised. It never throws.
   */
  async function auditInline(
    organizationId: string,
    system: System,
    jobId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    const session = { organizationId, actorId: system.system_actor_id };
    await withSession(options.db, session, async (tx) => {
      const recorded = await one<{ id: string }>(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${jobId} LIMIT 1`,
      );
      if (recorded) return;
      await audit(
        tx,
        { organizationId, actorId: system.system_actor_id, now: options.clock.now() },
        {
          kind: "job_failed",
          actorId: system.system_actor_id,
          channel: "system",
          subjectKind: "job",
          subjectId: jobId,
          detail,
        },
      );
    }).catch(() => {});
  }

  const runOnce = async (): Promise<number> => {
    const batch = (async () => {
      const jobs = await withSession(options.db, { worker: true }, (tx) =>
        claim(tx, { workerId: id, now: options.clock.now(), limit: concurrency, kinds }),
      );
      await Promise.all(jobs.map(runJob));
      return jobs.length;
    })();
    inFlight = batch.catch(() => 0);
    return batch;
  };

  const maintenance: Worker["maintenance"] = () =>
    withSession(options.db, { worker: true }, async (tx) => {
      const lock = await one<{ ok: boolean }>(
        tx,
        sql`SELECT pg_try_advisory_xact_lock(hashtext('ofrecord_maintenance')) AS ok`,
      );
      if (!lock?.ok) return null;
      const now = options.clock.now();
      let reclaimed = 0;
      for (const [kind, spec] of Object.entries(known)) {
        reclaimed += await reclaim(tx, { now, leaseSeconds: spec.leaseSeconds, kind });
      }
      const deleted = await retention(tx, { now, days: options.retentionDays ?? 7 });
      // Expiry is judged by the database clock, as the policies that show the worker expired rows do.
      const keys = await tx.execute(sql`DELETE FROM idempotency_keys WHERE expires_at < now()`);
      const sessions = await purgeExpiredSessions(tx);
      const magicLinks = await purgeExpiredMagicLinks(tx);
      return { reclaimed, deleted, keys: keys.rowCount ?? 0, sessions, magicLinks };
    });

  const tick = async () => {
    if (!running) return;
    let ran = 0;
    try {
      ran = await runOnce();
    } catch {
      ran = 0;
    }
    if (running) timer = setTimeout(tick, ran > 0 ? 0 : pollMs);
  };

  return {
    id,
    runOnce,
    maintenance,
    start() {
      if (running) return;
      running = true;
      timer = setTimeout(tick, 0);
      maintenanceTimer = setInterval(
        () => void maintenance().catch(() => null),
        options.maintenanceMs ?? 60_000,
      );
    },
    async stop() {
      running = false;
      if (timer) clearTimeout(timer);
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      await inFlight;
    },
  };
}
