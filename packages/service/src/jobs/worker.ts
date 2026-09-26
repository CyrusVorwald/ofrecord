import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { purgeExpiredSessions } from "../auth/sessions.ts";
import { systemPermissions } from "../permissions.ts";
import type { OperationContext, ServiceDefaults } from "../registry/definition.ts";
import { one, withSession } from "../session/index.ts";
import { type ClaimedJob, claim, complete, fail, reclaim, retention } from "./queue.ts";

/**
 * The worker (docs/tenancy-and-authorization.md, `app.worker`): claims and settles jobs across
 * Organizations under the worker session, and runs each job's handler under a bound session as the
 * job's Organization's system Actor, since the worker session sees no tenant row. It claims only
 * the kinds it knows, so a rolling deploy never fails a newer kind.
 */
export interface JobKind {
  handler(ctx: OperationContext, job: ClaimedJob): Promise<void>;
  maxAttempts: number;
  leaseSeconds: number;
}

export interface WorkerOptions {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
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
  /** Reclaims expired leases per kind, deletes old succeeded jobs and expired idempotency keys. One instance at a time. */
  maintenance(): Promise<{
    reclaimed: number;
    deleted: number;
    keys: number;
    sessions: number;
  } | null>;
  start(): void;
  /** Stops claiming and waits for in-flight jobs; never rejects. */
  stop(): Promise<void>;
}

export function createWorker(options: WorkerOptions): Worker {
  const id = options.id ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const pollMs = options.pollMs ?? 2000;
  const concurrency = options.concurrency ?? 4;
  const kinds = Object.keys(options.kinds);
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

  async function runJob(job: ClaimedJob): Promise<void> {
    const now = options.clock.now();
    const kind = options.kinds[job.kind];
    let failure: string | undefined;
    try {
      if (!kind) throw new Error(`No handler is registered for jobs of kind ${job.kind}.`);
      const system = await systemActorOf(job.organization_id);
      if (!system) throw new Error("The job's organization was not found.");
      const session = { organizationId: job.organization_id, actorId: system.system_actor_id };
      await withSession(options.db, session, async (tx) => {
        const permissions = systemPermissions();
        const ctx: OperationContext = {
          session,
          actor: { id: system.system_actor_id, kind: "system", displayName: system.display_name },
          channel: "system",
          tx,
          now,
          clock: options.clock,
          ports: options.ports,
          defaults: options.defaults,
          permissions,
          require: permissions.require,
          afterCommit: () => {},
          onRollback: () => {},
        };
        await kind.handler(ctx, job);
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    try {
      if (failure === undefined) {
        await withSession(options.db, { worker: true }, (tx) =>
          complete(tx, { jobId: job.id, workerId: id, now: options.clock.now() }),
        );
        return;
      }
      const message = failure;
      const outcome = await withSession(options.db, { worker: true }, (tx) =>
        fail(tx, {
          jobId: job.id,
          workerId: id,
          now: options.clock.now(),
          error: message,
          maxAttempts: kind?.maxAttempts ?? 1,
        }),
      );
      if (outcome !== "failed") return;
      // Nothing fails silently (docs/product-principles.md): the failure is in the audit log.
      const system = await systemActorOf(job.organization_id);
      if (!system) return;
      await withSession(
        options.db,
        { organizationId: job.organization_id, actorId: system.system_actor_id },
        (tx) =>
          audit(
            tx,
            {
              organizationId: job.organization_id,
              actorId: system.system_actor_id,
              now: options.clock.now(),
            },
            {
              kind: "job_failed",
              actorId: system.system_actor_id,
              channel: "system",
              subjectKind: "job",
              subjectId: job.id,
              detail: { kind: job.kind, attempts: job.attempts, error: message },
            },
          ),
      );
    } catch {
      // Settling failed; the lease expires and the job runs again.
    }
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
      for (const [kind, spec] of Object.entries(options.kinds)) {
        reclaimed += await reclaim(tx, { now, leaseSeconds: spec.leaseSeconds, kind });
      }
      const deleted = await retention(tx, { now, days: options.retentionDays ?? 7 });
      const keys = await tx.execute(sql`DELETE FROM idempotency_keys WHERE expires_at < ${now}`);
      const sessions = await purgeExpiredSessions(tx, now);
      return { reclaimed, deleted, keys: keys.rowCount ?? 0, sessions };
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
