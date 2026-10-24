import { setTimeout as sleep } from "node:timers/promises";
import type { Channel } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { startRenewals } from "../audit-package/renewal.ts";
import { purgeAbandonedUploads } from "../documents/files.ts";
import { cleanError } from "../errors.ts";
import { purgeImports } from "../imports/purge.ts";
import { startDigests } from "../notifications/digest.ts";
import { noticeCeilingChanges } from "../organization/ceiling-seen.ts";
import { systemActorOf, systemPermissions } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type { ActingActor, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { startDisposals } from "../retention/disposal.ts";
import { one, withSession } from "../session/index.ts";
import { idsOf, type PurgeBatch, purgeDeliveryLog, purgeExpired, purgeUnsent } from "../sql.ts";
import { endExpiredWaits } from "../webhooks/waits.ts";
import type { JobKind, RegistryExecute, WorkerView } from "./kind.ts";
import {
  type ClaimedJob,
  claim,
  complete,
  fail,
  type LapsedJob,
  lapsedBefore,
  lapsedLeases,
  purgeSucceededJobs,
  renew,
} from "./queue.ts";
import {
  failedJobOf,
  RECORD_JOB_FAILURE_JOB,
  RecordJobFailurePayload,
  recordFailureOnce,
  recordJobFailure,
} from "./record-failure.ts";
import { retryOf } from "./retry.ts";

/** A failed attempt: its error as stored, and whether and when it is tried again (`retryOf`). */
type Failure = { error: string; final: boolean; notBefore?: Date };

/** Why an attempt that did not throw still failed; each is tried again, as a thrown error is. */
export const ENDED = {
  /** Its lease lapsed: the worker running it stopped, or could not renew it. */
  stopped: "The worker running it stopped.",
  /** It ran past its kind's time limit. */
  tooLong: "It took too long.",
  /** The worker was stopped and its grace ran out first. */
  shutDown: "The worker stopped while it ran.",
} as const;

/** The rows one purge batch touches, as pg-boss deletes completed jobs a batch at a time. */
const PURGE_BATCH = 5_000;
/** How long one maintenance run keeps starting purge batches. */
const PURGE_BUDGET_MS = 10_000;

/** How long `stop()` waits for in-flight jobs before it aborts them, as graphile-worker's gracefulShutdownAbortTimeout. */
const STOP_GRACE_MS = 30_000;

/** A kind's time limit, three of its leases when it names none. */
const timeoutMs = (kind: JobKind) => (kind.timeoutSeconds ?? kind.leaseSeconds * 3) * 1000;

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
  /** How many jobs run at once, each slot claiming its next as soon as its last settles. */
  concurrency?: number;
  /** How long `stop()` waits for in-flight jobs before it aborts them; thirty seconds when absent. */
  stopGraceMs?: number;
  /** How often maintenance runs; default one minute. */
  maintenanceMs?: number;
  retentionDays?: number;
  /**
   * The rows one purge batch deletes, 5,000 when absent, and how long one maintenance run keeps
   * starting batches, 10 seconds when absent: what is left waits for the next run (runtime R2-12).
   */
  purge?: { batch?: number; budgetMs?: number };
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
   * Settles each lease that lapsed as a failed attempt (G-1), deletes old succeeded jobs, expired
   * idempotency keys, sessions, emailed links, App tokens a month past their expiry, unsent words
   * and import drafts untouched for 30 days, applied imports' file copies once their Undo is over,
   * webhook deliveries last tried 30 days ago, removes expired uploads with the bytes of those never
   * confirmed, ends callbacks' waits past their expiry, tells each Organization of a changed profile ceiling (A), starts the hourly
   * daily-summary run in each Organization with none waiting, and queues the renewal of each Audit
   * package's archive timestamp that is due (audit-package/renewal.ts). One instance at a time;
   * null when another holds the turn.
   */
  maintenance(): Promise<Maintenance | null>;
  start(): void;
  /**
   * Stops claiming and waits for in-flight jobs, up to its grace; then aborts what still runs and
   * settles it as a failed attempt. Waits too for a maintenance run in flight, which stops between
   * Organizations, so the caller may close the pool once it resolves. Never rejects.
   */
  stop(): Promise<void>;
}

/** What one maintenance run did, by count. */
type Maintenance = Awaited<ReturnType<typeof purge>> & {
  /** Leases that lapsed, each settled as a failed attempt (G-1). */
  lapsed: number;
  /** A person's unsent words untouched for 30 days (wave 4). */
  unsent: number;
  /** Callbacks' waits ended at their expiry, each address forgotten (service D-1). */
  waits: number;
  ceilings: number;
  digests: number;
  /** Audit packages whose archive timestamp is due for renewal, queued (wave 5 fix phase). */
  renewals: number;
  /** Organizations whose daily disposal was queued (wave 6, slice F). */
  disposals: number;
};

export function createWorker(options: WorkerOptions): Worker {
  const id = options.id ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const pollMs = options.pollMs ?? 2000;
  const concurrency = options.concurrency ?? 4;
  if (RECORD_JOB_FAILURE_JOB in options.kinds)
    throw new Error(
      `The worker records failures itself; no kind may be named ${RECORD_JOB_FAILURE_JOB}.`,
    );
  // Recording a failure is built in: every worker can record the failures it causes.
  const known: Record<string, JobKind> = {
    [RECORD_JOB_FAILURE_JOB]: recordJobFailure,
    ...options.kinds,
  };
  const kinds = Object.keys(known).filter((k) => !options.hold?.includes(k));
  let running = false;
  /** Every job this worker runs, until it settles; `stop()` waits on them. */
  const inFlight = new Set<Promise<void>>();
  /** Every slot's loop while the worker runs (`start`). */
  let loops: Promise<void>[] = [];
  /** Wakes every slot waiting for due work when the worker stops. */
  let wake = new AbortController();
  /** Aborted when `stop()`'s grace ran out, ending every attempt still running. */
  let shutDown = new AbortController();
  let maintenanceTimer: NodeJS.Timeout | undefined;
  /** The maintenance run in flight, or the last one settled. */
  let maintaining: Promise<unknown> = Promise.resolve();
  /** When this worker last ended expired waits: once an hour is enough (`endExpiredWaits`). */
  let waitsEndedAt: number | undefined;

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
    signal?: AbortSignal,
    snapshot = false,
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
        snapshot,
      },
      // An attempt cut off (its time limit, the worker's stop, or a lost lease) opens nothing more
      // and commits nothing it was doing: it rolls back, since its job was settled without it.
      signal
        ? async (ctx) => {
            signal.throwIfAborted();
            const result = await fn(ctx);
            signal.throwIfAborted();
            return result;
          }
        : fn,
    );

  /** The view a job's code has of the worker: the kinds it knows and its own transactions. */
  const viewFor = (
    job: ClaimedJob,
    system: System,
    now: Date,
    signal: AbortSignal,
  ): WorkerView => ({
    kinds: known,
    transaction: (fn, channel) => inTransaction(job, system, now, fn, undefined, channel, signal),
    actingAs: (actor, fn, options) =>
      inTransaction(job, system, now, fn, actor, undefined, signal, options?.snapshot),
    ...(options.execute ? { execute: options.execute } : {}),
    deps: options,
    signal,
  });

  /**
   * Renews the job's lease a third of the way through it, until it settles (`renew`). A renewal
   * that finds the lease gone, settled as lapsed or taken by a later attempt, calls `lost`, as
   * BullMQ fails a job whose lock was lost.
   */
  const keepLease = (job: ClaimedJob, kind: JobKind, lost: () => void) => {
    const timer = setInterval(
      () =>
        void withSession(options.db, { worker: true }, (tx) =>
          renew(tx, {
            jobId: job.id,
            workerId: id,
            attempt: job.attempts,
            now: options.clock.now(),
          }),
        ).then(
          (held) => {
            if (!held) lost();
          },
          (error) => options.onError?.("worker: renew", error),
        ),
      (kind.leaseSeconds * 1000) / 3,
    );
    timer.unref();
    return () => clearInterval(timer);
  };

  /**
   * Runs one attempt and settles it: completed when it held; otherwise failed through
   * `settleFailure`, whether it threw, ran past its kind's time limit, or was still running when
   * `stop()`'s grace ran out. A time limit or a stop aborts the attempt's signal, and the attempt is
   * settled at once, so its slot is free whether or not its code heeds the signal.
   */
  function runJob(job: ClaimedJob): Promise<void> {
    const running = runAndSettle(job).finally(() => inFlight.delete(running));
    inFlight.add(running);
    return running;
  }

  async function runAndSettle(job: ClaimedJob): Promise<void> {
    const now = options.clock.now();
    const kind = known[job.kind] as JobKind; // claim takes only known kinds
    const abort = new AbortController();
    let system: System | undefined;
    let onLost = () => {};
    const release = keepLease(job, kind, () => onLost());
    const attempt = (async (): Promise<Failure | undefined> => {
      try {
        system = await systemActorFor(job.organization_id);
        if (!system) throw new Error("The job's organization was not found.");
        const view = viewFor(job, system, now, abort.signal);
        if (kind.perform) await kind.perform(job, view);
        else await view.transaction((ctx) => kind.handler(ctx, job, view));
        return undefined;
      } catch (error) {
        // The error itself decides the retry; its cleaned text is what is stored.
        return { error: cleanError(error), ...retryOf(error, options.clock.now()) };
      }
    })();
    // The attempt races its time limit and the worker's stop; whichever ends first settles it.
    let timer: NodeJS.Timeout | undefined;
    let onStop = () => {};
    const cut = new Promise<{ cut: string } | { lost: true }>((resolve) => {
      timer = setTimeout(() => resolve({ cut: ENDED.tooLong }), timeoutMs(kind));
      timer.unref();
      onLost = () => resolve({ lost: true });
      onStop = () => resolve({ cut: ENDED.shutDown });
      if (shutDown.signal.aborted) onStop();
      else shutDown.signal.addEventListener("abort", onStop);
    });
    const ended = await Promise.race([attempt.then((failed) => ({ failed })), cut]);
    clearTimeout(timer);
    shutDown.signal.removeEventListener("abort", onStop);
    release();
    let failure: Failure | undefined;
    if ("lost" in ended) {
      // Settled without it, as lapsed, or its job claimed again: it stops, and settles nothing.
      abort.abort(new Error(ENDED.stopped));
      return;
    }
    if ("failed" in ended) failure = ended.failed;
    else {
      abort.abort(new Error(ended.cut));
      failure = { error: ended.cut, final: false };
    }
    try {
      if (failure === undefined) {
        await withSession(options.db, { worker: true }, (tx) =>
          complete(tx, {
            jobId: job.id,
            workerId: id,
            attempt: job.attempts,
            now: options.clock.now(),
          }),
        );
        return;
      }
      await settleFailure(job, kind, failure, system);
    } catch (error) {
      // Settling failed; the lease lapses and maintenance settles it.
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
   * written) cannot run the job again without end. Every way an attempt ends that is not a success
   * comes here: a throw, a time limit, a stop, and a lease that lapsed (`settleLapsed`).
   */
  async function settleFailure(
    job: ClaimedJob,
    kind: JobKind,
    failure: Failure,
    ran: System | undefined,
    lapsed?: { holder: string; before: Date },
  ): Promise<void> {
    const { error } = failure;
    // An attempt cut off before it read its Organization's System still records its failure.
    const system = ran ?? (await systemActorFor(job.organization_id).catch(() => undefined));
    // One decision, from the thrown error, carried to both ways of settling; a lapsed lease is
    // settled for the worker that held it, and only while it is still lapsed.
    const settle = {
      ...failure,
      jobId: job.id,
      workerId: lapsed?.holder ?? id,
      attempt: job.attempts,
      maxAttempts: kind.maxAttempts,
      ...(lapsed ? { lapsedBefore: lapsed.before } : {}),
    };
    let outcome: Awaited<ReturnType<typeof fail>>;
    let settleError: string | undefined;
    try {
      outcome = await settleWithFollowUp(job, system, settle);
    } catch (cause) {
      settleError = cleanError(cause);
      outcome = await withSession(options.db, { worker: true }, (tx) =>
        fail(tx, { ...settle, now: options.clock.now() }),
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
    settle: Omit<Parameters<typeof fail>[1], "now">,
  ) {
    const { error } = settle;
    const session = system
      ? { worker: true, organizationId: job.organization_id, actorId: system.id }
      : { worker: true };
    return withSession(options.db, session, async (tx) => {
      const settled = await fail(tx, { ...settle, now: options.clock.now() });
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

  /** Claims up to `limit` due jobs and runs them; answers how many it claimed. */
  const claimAndRun = async (limit: number): Promise<number> => {
    const jobs = await withSession(options.db, { worker: true }, (tx) =>
      claim(tx, {
        workerId: id,
        now: options.clock.now(),
        limit,
        kinds,
        ...(options.organizations ? { organizations: options.organizations } : {}),
      }),
    );
    await Promise.all(jobs.map(runJob));
    return jobs.length;
  };

  /**
   * One slot (G-2): claims a job and claims its next as soon as it settles, as each of
   * graphile-worker's pool claims its own, so a slow job holds only its own slot. With nothing due
   * it waits `pollMs`, cut short when the worker stops.
   */
  const slot = async () => {
    while (running) {
      let ran = 0;
      try {
        ran = await claimAndRun(1);
      } catch (error) {
        options.onError?.("worker: claim", error);
      }
      if (running && ran === 0)
        await sleep(pollMs, undefined, { signal: wake.signal }).catch(() => undefined);
    }
  };

  /**
   * Settles every lease that lapsed as a failed attempt for the worker that held it, through the
   * settle a thrown error takes, so its failure is recorded once its attempts run out (G-1).
   */
  const settleLapsed = async (lapsed: { job: LapsedJob; before: Date }[]) => {
    for (const { job, before } of lapsed) {
      const kind = known[job.kind] as JobKind;
      await settleFailure(job, kind, { error: ENDED.stopped, final: false }, undefined, {
        holder: job.locked_by,
        before,
      }).catch((error) => options.onError?.("worker: settle", error));
    }
  };

  /**
   * Ends expired waits once an hour: it opens a transaction per Organization, since the worker
   * session cannot read callbacks, and an address kept up to an hour past its expiry is still
   * forgotten once its wait is over (docs/security.md). Answers how many it ended.
   */
  const endWaitsHourly = async (signal: AbortSignal | undefined) => {
    const now = options.clock.now();
    if (waitsEndedAt !== undefined && now.getTime() - waitsEndedAt < 3_600_000) return 0;
    waitsEndedAt = now.getTime();
    return endExpiredWaits(
      options.db,
      now,
      (error) => options.onError?.("worker: waits", error),
      signal,
    );
  };

  // The ceilings are told after the purges commit, so no Organization's failure undoes them.
  const maintenance: Worker["maintenance"] = async () => {
    // A run the worker started ends between Organizations once it stops, so `stop()` returns
    // within its grace (runtime audit R1-15); one called directly runs to its end.
    const signal = running ? wake.signal : undefined;
    const lapsed = await withSession(options.db, { worker: true }, async (tx) => {
      const lock = await one<{ ok: boolean }>(
        tx,
        sql`SELECT pg_try_advisory_xact_lock(hashtext('ofrecord_maintenance')) AS ok`,
      );
      if (!lock?.ok) return null;
      const now = options.clock.now();
      const found: { job: LapsedJob; before: Date }[] = [];
      for (const [kind, spec] of Object.entries(known)) {
        const before = lapsedBefore({ now, leaseSeconds: spec.leaseSeconds });
        for (const job of await lapsedLeases(tx, { before, kind })) found.push({ job, before });
      }
      return found;
    });
    if (!lapsed) return null;
    await settleLapsed(lapsed);
    const purged = await purge(options, options.clock.now(), signal);
    const told = (error: unknown) => options.onError?.("worker: ceiling", error);
    const started = (error: unknown) => options.onError?.("worker: digests", error);
    return {
      lapsed: lapsed.length,
      ...purged,
      unsent: await purgeUnsent(options.db, signal),
      waits: await endWaitsHourly(signal),
      ceilings: await noticeCeilingChanges(options, told, signal),
      digests: await startDigests(options, options.clock.now(), started, signal),
      renewals: await startRenewals(
        options.db,
        options.clock.now(),
        (error) => options.onError?.("worker: renewals", error),
        signal,
      ),
      disposals: await startDisposals(
        options.db,
        options.clock.now(),
        (error) => options.onError?.("worker: disposals", error),
        signal,
      ),
    };
  };

  const worker: Worker = {
    id,
    runOnce: () => claimAndRun(concurrency),
    maintenance,
    start() {
      if (running) return;
      running = true;
      wake = new AbortController();
      shutDown = new AbortController();
      loops = Array.from({ length: concurrency }, slot);
      // Each run is timed from the end of the last, as graphile-worker times its maintenance, so a
      // slow run never overlaps the next in this process, and `stop()` waits for the one running
      // (runtime audit R1-15).
      const every = options.maintenanceMs ?? 60_000;
      const tick = () => {
        maintaining = maintenance()
          .catch((error) => options.onError?.("worker: maintenance", error))
          .finally(() => {
            if (running) maintenanceTimer = setTimeout(tick, every);
          });
      };
      maintenanceTimer = setTimeout(tick, every);
    },
    async stop() {
      running = false;
      wake.abort();
      clearTimeout(maintenanceTimer);
      const all = () => Promise.all([...loops, ...inFlight, maintaining]);
      const settled = all().then(() => true);
      const graced = sleep(options.stopGraceMs ?? STOP_GRACE_MS, false, { ref: false });
      if (!(await Promise.race([settled, graced]))) shutDown.abort();
      await all();
      loops = [];
    },
  };
  return worker;
}

/**
 * The purges of one maintenance run, each a batch at a time in a transaction of its own under the
 * worker session, so no purge holds locks or WAL for a whole backlog, and a statement timeout in one
 * batch loses that batch alone (runtime audit R2-12): old succeeded jobs, expired keys, sessions,
 * links and App tokens, the delivery log, abandoned uploads and import drafts. Batches are started
 * until the run's time budget is spent, or the worker stops; each purge runs at least one.
 * Answers each count.
 *
 * The maintenance lock covers only the listing of lapsed leases, so two processes may purge at
 * once. That is harmless: each batch's DELETE locks the rows it takes, a row the other deleted first
 * is skipped after a short wait, and both choose ids in the same order, so they do not deadlock.
 * The cost is a second scan, and a run that stops early when the other took its rows.
 */
async function purge(options: WorkerOptions, now: Date, signal: AbortSignal | undefined) {
  const size = options.purge?.batch ?? PURGE_BATCH;
  const until = performance.now() + (options.purge?.budgetMs ?? PURGE_BUDGET_MS);
  const run = async (batches: PurgeBatch | PurgeBatch[]) => {
    let total = 0;
    for (const batch of [batches].flat()) {
      for (;;) {
        const done = await withSession(options.db, { worker: true }, (tx) =>
          tx.execute(batch(size)),
        );
        const n = done.rowCount ?? 0;
        total += n;
        if (n < size || performance.now() >= until || signal?.aborted) break;
      }
    }
    return total;
  };
  return {
    deleted: await run(purgeSucceededJobs({ now, days: options.retentionDays ?? 7 })),
    // Expiry is judged by the database clock, as the policies that show the worker expired rows do.
    keys: await run(
      (limit) =>
        sql`DELETE FROM idempotency_keys WHERE id IN (${idsOf("idempotency_keys", sql`expires_at < now()`, "expires_at", limit)})`,
    ),
    sessions: await run(purgeExpired("sessions")),
    magicLinks: await run(purgeExpired("magic_links")),
    // An App's token a month after it expired, its last use long shown (static review B17).
    appTokens: await run(purgeExpired("installation_tokens", 30)),
    /** Webhook deliveries settled and last tried 30 days ago, with their tries (wave 5). */
    deliveries: await run(purgeDeliveryLog),
    // Already bounded by its own limit; its storage deletes roll its batch back when one fails.
    uploads: await withSession(options.db, { worker: true }, (tx) =>
      purgeAbandonedUploads(tx, options.ports.storage),
    ),
    /** Import drafts untouched for 30 days, and applied imports' file copies once their Undo is over (wave 7). */
    imports: await run(purgeImports),
  };
}
