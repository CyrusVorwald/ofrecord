import type { Channel } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { startRenewals } from "../audit-package/renewal.ts";
import { purgeAbandonedUploads } from "../documents/files.ts";
import { cleanError } from "../errors.ts";
import { startDigests } from "../notifications/digest.ts";
import type { FailedJobSubject } from "../notifications/raise.ts";
import { noticeCeilingChanges } from "../organization/ceiling-seen.ts";
import { systemActorOf, systemPermissions } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type {
  ActingActor,
  CallerContext,
  OperationContext,
  ServiceDeps,
} from "../registry/definition.ts";
import { one, withSession } from "../session/index.ts";
import { purgeDeliveryLog, purgeExpired, purgeUnsent } from "../sql.ts";
import { type ClaimedJob, claim, complete, fail, reclaim, retention } from "./queue.ts";
import {
  failedJobOf,
  RECORD_JOB_FAILURE_JOB,
  RecordJobFailurePayload,
  recordFailureOnce,
  recordJobFailure,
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
 * `after_commit_failed`, and its rollback work runs when it fails, as `runInContext` runs them for
 * requests too.
 */
export type JobKind<P = Record<string, unknown>> = {
  maxAttempts: number;
  leaseSeconds: number;
  /**
   * What a job that ran out of attempts was for, so it can be raised to a person (notifications/
   * raise.ts); absent or null when the failure is only audited, as for sending a notice.
   */
  failure?(ctx: OperationContext, job: TypedJob<P>): Promise<FailedJobSubject | null>;
  /**
   * What the job's own subject records when it ran out of attempts, such as a Document Version
   * that could not be processed moving to `failed`. Runs in the follow-up that records the
   * failure, before `failure()`, in the same transaction, once.
   */
  onFailed?(ctx: OperationContext, job: TypedJob<P>, error: string): Promise<void>;
} & (
  | {
      /** Runs in one transaction the worker opens; `worker.kinds` is every kind it knows. */
      handler(ctx: OperationContext, job: TypedJob<P>, worker: WorkerView): Promise<void>;
      perform?: undefined;
    }
  | {
      /** Opens its own transactions with `worker.transaction`, for slow work that holds no lock. */
      perform(job: TypedJob<P>, worker: WorkerView): Promise<void>;
      handler?: undefined;
    }
);

/** A claimed job whose payload its kind's schema has read. */
export type TypedJob<P> = Omit<ClaimedJob, "payload"> & { payload: P };

/** What a handler may know of the worker running it. */
export interface WorkerView {
  kinds: Readonly<Record<string, JobKind>>;
  /**
   * Runs `fn` in a transaction of its own as the job's Organization's system Actor, with its
   * after-commit and rollback work run as the worker runs a handler's, on `channel`, `system` unless
   * the job writes what a registry reported, such as the FAC's Facts on `fac` (2).
   */
  transaction<T>(fn: (ctx: OperationContext) => Promise<T>, channel?: Channel): Promise<T>;
  /**
   * Runs `fn` as `transaction` does, under a session bound to `actor`, never the System's, on the
   * channel of its kind, with the permissions its own grants give it: the Check Actor's decision (A).
   */
  actingAs<T>(actor: ActingActor, fn: (ctx: OperationContext) => Promise<T>): Promise<T>;
  /**
   * Runs a registry operation as `caller`, as a request does: a press on an approval card decides
   * through the registry as the person (ADR 0014). Absent from a worker built without the registry.
   */
  execute?: RegistryExecute;
  /** What the service runs on, for a kind that reads as a person outside the worker's transactions. */
  deps: ServiceDeps;
}

/** Runs one registry operation as a caller, as `service.execute` does. */
export type RegistryExecute = (
  name: string,
  caller: CallerContext,
  input: unknown,
) => Promise<{ status: number; body: unknown; replayed: boolean }>;

export interface WorkerOptions extends ServiceDeps {
  kinds: Record<string, JobKind>;
  /** Kinds it leaves waiting for another worker, as the demo seed holds its notices until the end. */
  hold?: readonly string[];
  /**
   * Only these Organizations' jobs, as a test's worker keeps to its own in a database other tests'
   * share, where a clock moved days ahead would otherwise claim theirs too. A deployment's worker
   * claims every Organization's.
   */
  organizations?: readonly string[];
  id?: string;
  pollMs?: number;
  concurrency?: number;
  /** How often maintenance runs; default one minute. */
  maintenanceMs?: number;
  retentionDays?: number;
  /** Told of a claim, a settle, or a maintenance run that failed; each is tried again later. */
  onError?: (where: string, error: unknown) => void;
  /** The registry, for a kind that runs an operation as a person (`WorkerView.execute`). */
  execute?: RegistryExecute;
}

export interface Worker {
  readonly id: string;
  /** Claims and runs up to `concurrency` due jobs once; returns how many ran. */
  runOnce(): Promise<number>;
  /**
   * Reclaims expired leases per kind, deletes old succeeded jobs, expired idempotency keys,
   * sessions, emailed links, unsent words untouched for 30 days, webhook deliveries last tried 30 days ago, removes expired uploads with the bytes of those never confirmed,
   * tells each Organization of a changed profile ceiling (A), starts the hourly daily-summary
   * run in each Organization with none waiting, and queues the renewal of each Audit package's
   * archive timestamp that is due (audit-package/renewal.ts). One instance at a time.
   */
  maintenance(): Promise<{
    reclaimed: number;
    deleted: number;
    keys: number;
    sessions: number;
    magicLinks: number;
    /** A person's unsent words untouched for 30 days (wave 4). */
    unsent: number;
    /** Webhook deliveries settled and last tried 30 days ago, with their tries (wave 5). */
    deliveries: number;
    uploads: number;
    ceilings: number;
    digests: number;
    /** Audit packages whose archive timestamp is due for renewal, queued (wave 5 fix phase). */
    renewals: number;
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
  const kinds = Object.keys(known).filter((k) => !options.hold?.includes(k));
  let running = false;
  let inFlight: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let maintenanceTimer: NodeJS.Timeout | undefined;

  const systemActorFor = (organizationId: string) =>
    withSession(options.db, { organizationId }, (tx) => systemActorOf(tx, organizationId));

  type System = { id: string; displayName: string };

  /**
   * One transaction for a job as `actor`, by default its Organization's system Actor, which holds
   * every permission, on the channel of its kind or `channel`; any other Actor holds what its grants give it.
   * After-commit and rollback work run as `runInContext` runs them, the job named as the subject of
   * a failure.
   */
  const inTransaction = <T>(
    job: Pick<ClaimedJob, "id" | "kind" | "organization_id">,
    system: System,
    now: Date,
    fn: (ctx: OperationContext) => Promise<T>,
    actor: ActingActor = { id: system.id, kind: "system", displayName: system.displayName },
    channel: Channel = actor.kind === "check" ? "check" : "system",
  ): Promise<T> =>
    runInContext(
      options,
      {
        session: { organizationId: job.organization_id, actorId: actor.id },
        actor,
        channel,
      },
      {
        ...(actor.kind === "system" ? { permissions: systemPermissions() } : {}),
        auditSubject: { kind: "job", id: job.id, detail: { kind: job.kind } },
        now,
      },
      fn,
    );

  /** The view a job's code has of the worker: the kinds it knows and its own transactions. */
  const viewFor = (job: ClaimedJob, system: System, now: Date): WorkerView => ({
    kinds: known,
    transaction: (fn, channel) => inTransaction(job, system, now, fn, undefined, channel),
    actingAs: (actor, fn) => inTransaction(job, system, now, fn, actor),
    ...(options.execute ? { execute: options.execute } : {}),
    deps: options,
  });

  async function runJob(job: ClaimedJob): Promise<void> {
    const now = options.clock.now();
    const kind = known[job.kind] as JobKind; // claim takes only known kinds
    let failure: string | undefined;
    let system: System | undefined;
    try {
      system = await systemActorFor(job.organization_id);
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
      await settleFailure(job, kind, failure, system);
    } catch (error) {
      // Settling failed; the lease expires and the job runs again.
      options.onError?.("worker: settle", error);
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
    kind: JobKind,
    error: string,
    system: System | undefined,
  ): Promise<void> {
    const maxAttempts = kind.maxAttempts;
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
      const p = RecordJobFailurePayload.parse(job.payload);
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
      ? { worker: true, organizationId: job.organization_id, actorId: system.id }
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
        await recordJobFailure.enqueue(
          tx,
          {
            organizationId: job.organization_id,
            actorId: system.id,
            now: options.clock.now(),
          },
          {
            job_id: job.id,
            job_kind: job.kind,
            attempts: job.attempts,
            error,
            payload: job.payload,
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
    await inTransaction(failed, system, options.clock.now(), (ctx) =>
      recordFailureOnce(ctx, failed, error, detail, known[failed.kind]?.onFailed),
    ).catch((auditError) => options.onError?.("worker: audit", auditError));
  }

  const runOnce = async (): Promise<number> => {
    const batch = (async () => {
      const jobs = await withSession(options.db, { worker: true }, (tx) =>
        claim(tx, {
          workerId: id,
          now: options.clock.now(),
          limit: concurrency,
          kinds,
          ...(options.organizations ? { organizations: options.organizations } : {}),
        }),
      );
      await Promise.all(jobs.map(runJob));
      return jobs.length;
    })();
    inFlight = batch.catch(() => 0);
    return batch;
  };

  // The ceilings are told after the purges commit, so no Organization's failure undoes them.
  const maintenance: Worker["maintenance"] = async () => {
    const purged = await withSession(options.db, { worker: true }, async (tx) => {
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
      const sessions = await purgeExpired(tx, "sessions");
      const magicLinks = await purgeExpired(tx, "magic_links");
      const unsent = await purgeUnsent(tx);
      const deliveries = await purgeDeliveryLog(tx);
      const uploads = await purgeAbandonedUploads(tx, options.ports.storage);
      return {
        reclaimed,
        deleted,
        keys: keys.rowCount ?? 0,
        sessions,
        magicLinks,
        unsent,
        deliveries,
        uploads,
      };
    });
    const told = (error: unknown) => options.onError?.("worker: ceiling", error);
    const started = (error: unknown) => options.onError?.("worker: digests", error);
    return (
      purged && {
        ...purged,
        ceilings: await noticeCeilingChanges(options, told),
        digests: await startDigests(options, options.clock.now(), started),
        renewals: await startRenewals(options.db, options.clock.now(), (error) =>
          options.onError?.("worker: renewals", error),
        ),
      }
    );
  };

  const tick = async () => {
    if (!running) return;
    let ran = 0;
    try {
      ran = await runOnce();
    } catch (error) {
      options.onError?.("worker: claim", error);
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
        () => void maintenance().catch((error) => options.onError?.("worker: maintenance", error)),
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
  return worker;
}
