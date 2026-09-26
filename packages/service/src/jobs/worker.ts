import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { purgeExpiredMagicLinks } from "../auth/magic-links.ts";
import { purgeExpiredSessions } from "../auth/sessions.ts";
import { purgeAbandonedUploads } from "../documents/index.ts";
import type { FailedJobSubject } from "../notifications/raise.ts";
import { systemPermissions } from "../permissions.ts";
import type { OperationContext, ServiceDefaults } from "../registry/definition.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { type ClaimedJob, claim, complete, enqueue, fail, reclaim, retention } from "./queue.ts";
import {
  failedJobOf,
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
 *
 * A kind names `handler`, which the worker runs in one transaction it opens, or `perform`, for a
 * kind that must not hold a transaction, and the locks in it, across slow work such as rendering a
 * PDF: the worker opens none, and the kind opens each of its own with `worker.transaction`. Either
 * way a transaction's after-commit work runs once it holds, a failure of it audited as
 * `after_commit_failed`, and its rollback work runs when it fails, as `runAs` does for requests.
 */
export type JobKind = JobKindCommon &
  (
    | {
        /** `worker.kinds` is every kind the running worker knows, for a job about another job. */
        handler(ctx: OperationContext, job: ClaimedJob, worker: WorkerView): Promise<void>;
        perform?: undefined;
      }
    | {
        perform(job: ClaimedJob, worker: WorkerView): Promise<void>;
        handler?: undefined;
      }
  );

interface JobKindCommon {
  maxAttempts: number;
  leaseSeconds: number;
  /**
   * What a job that ran out of attempts was for, so it can be raised to a person (notifications/
   * raise.ts); absent or null when the failure is only audited, as for sending a notice.
   */
  failure?(ctx: OperationContext, job: ClaimedJob): Promise<FailedJobSubject | null>;
  /**
   * What the job's own subject records when it ran out of attempts, such as a Document Version
   * that could not be processed moving to `failed`. Runs in the follow-up that records the
   * failure, before `failure()`, in the same transaction, once.
   */
  onFailed?(ctx: OperationContext, job: ClaimedJob, error: string): Promise<void>;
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
  /**
   * Runs `fn` in a transaction of its own as the job's Organization's system Actor, with its
   * after-commit and rollback work run as the worker runs a handler's.
   */
  transaction<T>(fn: (ctx: OperationContext) => Promise<T>): Promise<T>;
}

/** The work a transaction defers: after it commits, or when it rolls back. */
interface Deferred {
  afterCommit: (() => Promise<void>)[];
  onRollback: (() => Promise<void>)[];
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
  /**
   * Reclaims expired leases per kind, deletes old succeeded jobs, expired idempotency keys,
   * sessions, and emailed links, and removes expired uploads with the bytes of those never
   * confirmed. One instance at a time.
   */
  maintenance(): Promise<{
    reclaimed: number;
    deleted: number;
    keys: number;
    sessions: number;
    magicLinks: number;
    uploads: number;
  } | null>;
  start(): void;
  /** Stops claiming and waits for in-flight jobs; never rejects. */
  stop(): Promise<void>;
}

export function createWorker(options: WorkerOptions): Worker {
  return buildWorker(options).worker;
}

/** The worker and its last-resort audit, which tests call directly to race two of them. */
export function buildWorker(options: WorkerOptions) {
  const id = options.id ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const pollMs = options.pollMs ?? 2000;
  const concurrency = options.concurrency ?? 4;
  // Recording a failure is built in: every worker can record the failures it causes.
  const known: Record<string, JobKind> = {
    [RECORD_JOB_FAILURE_JOB]: recordJobFailure,
    ...options.kinds,
  };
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
  const contextFor = (
    tx: Tx,
    organizationId: string,
    system: System,
    now: Date,
    deferred: Deferred,
  ) => {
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
      afterCommit: (fn) => deferred.afterCommit.push(fn),
      onRollback: (fn) => deferred.onRollback.push(fn),
    };
    return ctx;
  };

  /**
   * One transaction for a job as its Organization's system Actor. Rollback work runs when it fails
   * and the error is thrown on; after-commit work runs once it holds, and a failure of that work is
   * audited as `after_commit_failed` so nothing fails silently (docs/product-principles.md, 2).
   */
  async function inTransaction<T>(
    job: Pick<ClaimedJob, "id" | "kind" | "organization_id">,
    system: System,
    now: Date,
    fn: (ctx: OperationContext) => Promise<T>,
  ): Promise<T> {
    const deferred: Deferred = { afterCommit: [], onRollback: [] };
    const session = { organizationId: job.organization_id, actorId: system.system_actor_id };
    let result: T;
    try {
      result = await withSession(options.db, session, (tx) =>
        fn(contextFor(tx, job.organization_id, system, now, deferred)),
      );
    } catch (error) {
      for (const work of deferred.onRollback) await work().catch(() => {});
      throw error;
    }
    for (const work of deferred.afterCommit) {
      await work().catch((error: unknown) => auditAfterCommit(job, system, error));
    }
    return result;
  }

  async function auditAfterCommit(
    job: Pick<ClaimedJob, "id" | "kind" | "organization_id">,
    system: System,
    error: unknown,
  ): Promise<void> {
    const session = { organizationId: job.organization_id, actorId: system.system_actor_id };
    await withSession(options.db, session, (tx) =>
      audit(
        tx,
        {
          organizationId: job.organization_id,
          actorId: system.system_actor_id,
          now: options.clock.now(),
        },
        {
          kind: "after_commit_failed",
          actorId: system.system_actor_id,
          channel: "system",
          subjectKind: "job",
          subjectId: job.id,
          detail: { kind: job.kind, error: cleanError(error) },
        },
      ),
    ).catch(() => {});
  }

  /** The view a job's code has of the worker: the kinds it knows and its own transactions. */
  const viewFor = (job: ClaimedJob, system: System, now: Date): WorkerView => ({
    kinds: known,
    transaction: (fn) => inTransaction(job, system, now, fn),
  });

  async function runJob(job: ClaimedJob): Promise<void> {
    const now = options.clock.now();
    const kind = known[job.kind];
    let failure: string | undefined;
    try {
      if (!kind) throw new Error(`No handler is registered for jobs of kind ${job.kind}.`);
      const system = await systemActorOf(job.organization_id);
      if (!system) throw new Error("The job's organization was not found.");
      const view = viewFor(job, system, now);
      if (kind.perform) await kind.perform(job, view);
      else await view.transaction((ctx) => kind.handler(ctx, job, view));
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
      await auditInline(
        system,
        failedJobOf(job, p),
        {
          kind: p.job_kind,
          attempts: p.attempts,
          error: p.error,
          record_job_id: job.id,
          record_error: error,
        },
        p.error,
      );
    } else if (settleError !== undefined) {
      await auditInline(
        system,
        job,
        { kind: job.kind, attempts: job.attempts, error, record_error: settleError },
        error,
      );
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
   * The last resort when a failure cannot be recorded by the follow-up: the failed kind's
   * `onFailed`, so its subject still records the failure, then the failed job's `job_failed`
   * audit, written inline once, and nothing raised. `onFailed` runs in a savepoint, so a failure
   * of it still leaves the audit, which names its error. It locks the failed job's row first, so
   * it and the follow-up, or two of it, take turns. It never throws.
   */
  async function auditInline(
    system: System,
    failed: ClaimedJob,
    detail: Record<string, unknown>,
    error: string,
  ): Promise<void> {
    const organizationId = failed.organization_id;
    const jobId = failed.id;
    const onFailed = known[failed.kind]?.onFailed;
    await inTransaction(failed, system, options.clock.now(), async (ctx) => {
      const tx = ctx.tx;
      // The failed job's row lock, as the follow-up takes it: a commit that held but was reported
      // failed leaves a follow-up that may run at once, and two inline audits may race too; each
      // waits here, and the second finds the audit.
      await tx.execute(sql`SELECT id FROM jobs WHERE id = ${jobId} FOR UPDATE`);
      const recorded = await one<{ id: string }>(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${jobId} LIMIT 1`,
      );
      if (recorded) return;
      let onFailedError: string | undefined;
      if (onFailed) {
        try {
          await tx.transaction((inner) => onFailed({ ...ctx, tx: inner }, failed, error));
        } catch (cause) {
          onFailedError = cleanError(cause);
        }
      }
      await audit(
        tx,
        { organizationId, actorId: system.system_actor_id, now: options.clock.now() },
        {
          kind: "job_failed",
          actorId: system.system_actor_id,
          channel: "system",
          subjectKind: "job",
          subjectId: jobId,
          detail:
            onFailedError === undefined ? detail : { ...detail, on_failed_error: onFailedError },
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
      const uploads = await purgeAbandonedUploads(tx, options.ports.storage);
      return { reclaimed, deleted, keys: keys.rowCount ?? 0, sessions, magicLinks, uploads };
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

  const worker: Worker = {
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
  return { worker, auditInline, systemActorOf };
}
