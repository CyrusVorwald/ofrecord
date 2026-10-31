import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { systemActorOf } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import { startDisposals } from "../retention/disposal.ts";
import { scopeOf } from "../scope.ts";
import { rows, withSession } from "../session/index.ts";
import { tryLockTx } from "../sql.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../testing/harness.ts";
import { jobById } from "../testing/jobs.ts";
import { defineJobKind } from "./define.ts";
import type { JobKind } from "./kind.ts";
import { enqueue } from "./queue.ts";
import { recordFailureOnce, recordJobFailureKey } from "./record-failure.ts";
import { createWorker, ENDED, type WorkerOptions } from "./worker.ts";

/**
 * The worker's transactions (jobs/worker.ts): after-commit and rollback work run as they do for a
 * request, a kind may open several transactions of its own, and a failure to record a failure on
 * the job's own subject still leaves the audit and the notice.
 */
describe.skipIf(!hasDatabase())("the worker's transactions", () => {
  let h: Harness;
  const scope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  const add = (kind: string) =>
    h.sql("admin", (tx) => enqueue(tx, scope(), { kind, payload: {} })) as Promise<string>;
  const workerFor = (
    id: string,
    kinds: Record<string, JobKind>,
    extra: Partial<WorkerOptions> = {},
  ) => createWorker({ ...h.deps, kinds, id, ...extra });
  const key = (name: string) => `${h.organization.organizationId}/${name}`;

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("runs after-commit work once a handler's transaction holds, and rollback work when it fails", async () => {
    await h.ports.storage.put(key("kept-then-removed"), new Uint8Array([1]), "text/plain");
    await h.ports.storage.put(key("kept-on-rollback"), new Uint8Array([3]), "text/plain");
    const worker = workerFor("deferred", {
      "test-after-commit": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler(ctx) {
          ctx.afterCommit(() => ctx.ports.storage.delete(key("kept-then-removed")));
        },
      },
      "test-rollback": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler(ctx) {
          await ctx.ports.storage.put(key("rolled-back"), new Uint8Array([2]), "text/plain");
          ctx.onRollback(() => ctx.ports.storage.delete(key("rolled-back")));
          ctx.afterCommit(() => ctx.ports.storage.delete(key("kept-on-rollback")));
          throw new Error("The write after the put failed.");
        },
      },
    });
    await add("test-after-commit");
    await add("test-rollback");
    await worker.runOnce();
    expect(h.ports.storage.objects.has(key("kept-then-removed"))).toBe(false);
    expect(h.ports.storage.objects.has(key("rolled-back"))).toBe(false);
    expect(h.ports.storage.objects.has(key("kept-on-rollback"))).toBe(true);
  });

  it("audits after-commit work that fails", async () => {
    const worker = workerFor("deferred-failure", {
      "test-after-commit-fails": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler(ctx) {
          ctx.afterCommit(async () => {
            throw new Error("The bytes could not be removed.");
          });
        },
      },
    });
    const id = await add("test-after-commit-fails");
    await worker.runOnce();
    expect(await h.auditDetails("after_commit_failed", id)).toEqual([
      { kind: "test-after-commit-fails", error: "The bytes could not be removed." },
    ]);
  });

  it("audits rollback work that fails, and the job still fails with its own error", async () => {
    const worker = workerFor("rollback-failure", {
      "test-rollback-fails": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler(ctx) {
          ctx.onRollback(async () => {
            throw new Error("The stored bytes could not be removed.");
          });
          throw new Error("The job failed.");
        },
      },
    });
    const id = await add("test-rollback-fails");
    await worker.runOnce();
    expect(await h.auditDetails("rollback_failed", id)).toEqual([
      { kind: "test-rollback-fails", error: "The stored bytes could not be removed." },
    ]);
    const job = await h.sql("admin", (tx) =>
      rows<{ last_error: string }>(tx, sql`SELECT last_error FROM jobs WHERE id = ${id}`),
    );
    expect(job[0]?.last_error).toBe("The job failed.");
  });

  it("lets a kind open its own transactions, each committed or rolled back alone", async () => {
    const seen: string[] = [];
    const worker = workerFor("perform", {
      "test-perform": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async perform(_job, view) {
          await view.transaction(async (ctx) => {
            ctx.afterCommit(async () => {
              seen.push("first committed");
            });
          });
          seen.push("between");
          await view
            .transaction(async (ctx) => {
              ctx.onRollback(async () => {
                seen.push("second rolled back");
              });
              throw new Error("second");
            })
            .catch(() => seen.push("caught"));
        },
      },
    });
    await add("test-perform");
    await worker.runOnce();
    expect(seen).toEqual(["first committed", "between", "second rolled back", "caught"]);
  });

  it("still audits and raises a failure whose own subject could not record it", async () => {
    const worker = workerFor("on-failed", {
      "test-on-failed-throws": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("always");
        },
        async onFailed(ctx) {
          // A failed statement: without its savepoint the whole transaction would be lost.
          await ctx.tx.execute(sql`SELECT 1 / 0`);
        },
        async failure() {
          return {
            title: "Test failed",
            what: "run the test job",
            ownerActorIds: [h.people.requester.id],
            projectId: h.organization.projectId,
          };
        },
      },
    });
    const id = await add("test-on-failed-throws");
    await worker.runOnce();
    h.clock.advance(120_000);
    await worker.runOnce();
    expect(await h.auditDetails("job_failed", id)).toEqual([
      {
        kind: "test-on-failed-throws",
        attempts: 1,
        error: "always",
        on_failed_error: expect.any(String),
      },
    ]);
    const notices = await h.sql("system", (tx) =>
      rows<{ actor_id: string; kind: string }>(
        tx,
        sql`SELECT actor_id, kind FROM notifications WHERE key = ${`job_failed:${id}:${h.people.requester.id}`}`,
      ),
    );
    expect(notices).toEqual([{ actor_id: h.people.requester.id, kind: "job_failed" }]);
  });

  it("audits a job whose payload does not parse once, with the parse error, without running its failure hooks", async () => {
    const ran: string[] = [];
    const kind = defineJobKind({
      name: "test-bad-payload",
      payload: z.object({ count: z.number() }),
      maxAttempts: 1,
      leaseSeconds: 60,
      async handler() {
        ran.push("handler");
      },
      async onFailed() {
        ran.push("onFailed");
      },
      async failure() {
        ran.push("failure");
        return { title: "Test failed", what: "run the test job" };
      },
    });
    const worker = workerFor("bad-payload", { [kind.name]: kind });
    // Written past the kind's enqueue, as a row from an older release might be.
    const id = await add(kind.name);
    await worker.runOnce();
    h.clock.advance(120_000);
    await worker.runOnce();
    expect(await h.auditDetails("job_failed", id)).toEqual([
      { kind: kind.name, attempts: 1, error: expect.stringMatching(/expected number/) },
    ]);
    expect(ran).toEqual([]);
    const followUps = await h.sql("admin", (tx) =>
      rows<{ attempts: number; last_error: string | null; completed_at: Date | null }>(
        tx,
        sql`SELECT attempts, last_error, completed_at FROM jobs WHERE key = ${recordJobFailureKey(id)}`,
      ),
    );
    // The follow-up ran once and held: nothing in it threw.
    expect(followUps).toEqual([{ attempts: 1, last_error: null, completed_at: expect.any(Date) }]);
  });

  it("writes one job_failed audit and runs onFailed once when two records of one failure race", async () => {
    let onFailedRuns = 0;
    const inside = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const onFailed = async () => {
      onFailedRuns++;
      inside.resolve();
      await released.promise;
    };
    const organizationId = h.organization.organizationId;
    const id = await add("test-record-race");
    const job = await withSession(h.db, { worker: true }, (tx) => jobById(tx, id));
    const system = await withSession(h.db, { organizationId }, (tx) =>
      systemActorOf(tx, organizationId),
    );
    if (!job || !system) throw new Error("The job or the system actor is missing.");
    const detail = { kind: job.kind, attempts: 1, error: "always" };
    const record = () =>
      runInContext(
        h.deps,
        {
          session: { organizationId, actorId: system.id },
          actor: { id: system.id, kind: "system", displayName: system.displayName },
          channel: "system",
        },
        { auditSubject: { kind: "job", id, detail: {} } },
        (ctx) => recordFailureOnce(ctx, job, "always", detail, onFailed),
      );
    const first = record();
    await inside.promise;
    const second = record();
    // The second waits on the job's row while the first is inside onFailed.
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    released.resolve();
    await Promise.all([first, second]);
    const audits = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${id}`,
      ),
    );
    expect(audits).toHaveLength(1);
    expect(onFailedRuns).toBe(1);
  });

  /** A job's row, read as the administrator. */
  const jobRow = (jobId: string) => h.sql("admin", (tx) => jobById(tx, jobId));

  // graphile-worker's pool: each slot claims its next job as soon as its last settles (G-2).
  it("runs each slot on its own, so a slow job holds no other slot idle", async () => {
    const slow = Promise.withResolvers<void>();
    const quick: string[] = [];
    const worker = workerFor(
      "slots",
      {
        "test-slot-slow": { maxAttempts: 1, leaseSeconds: 60, perform: () => slow.promise },
        "test-slot-quick": {
          maxAttempts: 1,
          leaseSeconds: 60,
          async handler(_ctx, job) {
            quick.push(job.id);
          },
        },
      },
      { concurrency: 2, pollMs: 20 },
    );
    const slowId = await add("test-slot-slow");
    const quickIds = [
      await add("test-slot-quick"),
      await add("test-slot-quick"),
      await add("test-slot-quick"),
    ];
    worker.start();
    try {
      // Every quick job runs on the free slot while the slow one still holds the other.
      await expect.poll(() => quick.length, { timeout: 20_000 }).toBe(3);
      expect(quick.sort()).toEqual([...quickIds].sort());
      expect((await jobRow(slowId))?.completed_at).toBeNull();
    } finally {
      slow.resolve();
      await worker.stop();
    }
    expect((await jobRow(slowId))?.completed_at).not.toBeNull();
  });

  // pg-boss's expireInSeconds: an attempt past its limit fails and frees its slot (G-3).
  it("fails an attempt that runs past its time limit, aborting its signal, and tries it again", async () => {
    let signal: AbortSignal | undefined;
    const worker = workerFor("time-limit", {
      "test-hangs": {
        maxAttempts: 2,
        leaseSeconds: 60,
        timeoutSeconds: 0.2,
        perform(_job, view) {
          signal = view.signal;
          return new Promise<void>(() => {});
        },
      },
    });
    const id = await add("test-hangs");
    expect(await worker.runOnce()).toBe(1);
    expect(signal?.aborted).toBe(true);
    const row = await jobRow(id);
    expect(row).toMatchObject({
      attempts: 1,
      completed_at: null,
      locked_by: null,
      last_error: ENDED.tooLong,
    });
    expect(new Date(row?.run_at as Date).getTime()).toBeGreaterThan(h.clock.now().getTime());
  });

  // graphile-worker's gracefulShutdownAbortTimeout: stop() ends, whatever a job does (G-3).
  it("stops after its grace with a job that never ends, and settles that job as a failed attempt", async () => {
    let signal: AbortSignal | undefined;
    const claimed = Promise.withResolvers<void>();
    const worker = workerFor(
      "grace",
      {
        "test-never-ends": {
          maxAttempts: 2,
          leaseSeconds: 60,
          perform(_job, view) {
            signal = view.signal;
            claimed.resolve();
            return new Promise<void>(() => {});
          },
        },
      },
      { stopGraceMs: 100, pollMs: 20 },
    );
    const id = await add("test-never-ends");
    worker.start();
    await claimed.promise;
    await worker.stop();
    expect(signal?.aborted).toBe(true);
    expect(await jobRow(id)).toMatchObject({
      attempts: 1,
      completed_at: null,
      locked_by: null,
      last_error: ENDED.shutDown,
    });
  });

  // A fencing token per attempt (Kleppmann): every slot of a worker shares its id, so only the
  // attempt number tells a late attempt from the one now holding the job (service G-1).
  it("purges old succeeded jobs a batch at a time, each run stopping once its time is spent", async () => {
    // Runtime audit R2-12: one unbounded DELETE ... RETURNING id held a whole backlog in one transaction.
    await h.sql("admin", (tx) =>
      tx.execute(sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, completed_at, created_by_actor_id)
            SELECT gen_random_uuid(), ${h.organization.organizationId}, 'test-backlog', '{}', '2000-01-01', '2000-01-01', ${h.people.admin.id}
              FROM generate_series(1, 12000)`),
    );
    const left = async () =>
      (
        await h.sql("admin", (tx) =>
          rows<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'test-backlog'`,
          ),
        )
      )[0]?.n;
    const worker = workerFor("purging", {}, { purge: { batch: 5_000, budgetMs: 0 } });
    expect((await worker.maintenance())?.deleted).toBe(5_000);
    expect(await left()).toBe(7_000);
    await worker.maintenance();
    await worker.maintenance();
    expect(await left()).toBe(0);
  });

  it("runs maintenance one run at a time, and stop() waits for the run in flight", async () => {
    // Runtime audit R1-15: setInterval started a run every tick whatever the last was doing.
    const key = `maintenance-gate-${h.slug}`;
    await h.sql("admin", (tx) =>
      tx.execute(sql`INSERT INTO pending_uploads (id, organization_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id)
            VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${key}, 'text/plain', 1, '2000-01-01', ${h.people.admin.id})`),
    );
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const storage = h.deps.ports.storage;
    const worker = workerFor(
      "one-maintenance",
      {},
      {
        maintenanceMs: 5,
        ports: {
          ...h.deps.ports,
          storage: {
            ...storage,
            async delete(at: string) {
              if (at === key) {
                reached.resolve();
                await gate.promise;
              }
              return storage.delete(at);
            },
          },
        },
      },
    );
    worker.start();
    await reached.promise;
    // A second run would now wait on the first one's deleted row.
    await sleep(200);
    const waiting = await h.db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    expect(waiting.rows).toEqual([]);
    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await sleep(100);
    expect(stopped).toBe(false);
    gate.resolve();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("ends a maintenance run between Organizations once the worker stops, queueing nothing more", async () => {
    // Runtime audit R1-15: stop() waited for the whole pass, every Organization's digests,
    // ceilings, renewals and disposals, past its grace.
    h.clock.advance(3 * 24 * 3_600_000);
    const day = h.clock.now().toISOString().slice(0, 10);
    const key = `maintenance-stop-${h.slug}`;
    await h.sql("admin", (tx) =>
      tx.execute(sql`INSERT INTO pending_uploads (id, organization_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id)
            VALUES (gen_random_uuid(), ${h.organization.organizationId}, ${key}, 'text/plain', 1, '2000-01-01', ${h.people.admin.id})`),
    );
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const storage = h.deps.ports.storage;
    const worker = workerFor(
      "stopping-maintenance",
      {},
      {
        maintenanceMs: 5,
        ports: {
          ...h.deps.ports,
          storage: {
            ...storage,
            async delete(at: string) {
              if (at === key) {
                reached.resolve();
                await gate.promise;
              }
              return storage.delete(at);
            },
          },
        },
      },
    );
    worker.start();
    await reached.promise;
    const stopping = worker.stop();
    gate.resolve();
    await stopping;
    const queued = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM jobs WHERE organization_id = ${h.organization.organizationId}
             AND key = ${`dispose-material:${day}`}`,
      ),
    );
    expect(queued).toEqual([]);
  });

  it("lets an attempt whose lease lapsed settle nothing when it ends late, though its own worker claimed the job again", async () => {
    const entered = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const released = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const kinds: Record<string, JobKind> = {
      "test-fenced": {
        maxAttempts: 3,
        leaseSeconds: 60,
        async perform(job) {
          const n = job.attempts - 1;
          entered[n]?.resolve();
          await released[n]?.promise;
        },
      },
    };
    const worker = workerFor("fenced", kinds, { concurrency: 2 });
    const other = workerFor("fenced-maintenance", kinds);
    const id = await add("test-fenced");
    const first = worker.runOnce();
    await entered[0]?.promise;
    // The first attempt's lease lapses while it still runs; another worker settles it.
    h.clock.advance(61_000);
    await other.maintenance();
    expect(await jobRow(id)).toMatchObject({ last_error: ENDED.stopped, locked_by: null });
    // After the backoff the same worker's free slot claims it again.
    h.clock.advance(60_000);
    const second = worker.runOnce();
    await entered[1]?.promise;
    // The first attempt ends late and settles: the job is still the second attempt's.
    released[0]?.resolve();
    await first;
    expect(await jobRow(id)).toMatchObject({
      attempts: 2,
      completed_at: null,
      locked_by: "fenced",
    });
    released[1]?.resolve();
    await second;
    expect((await jobRow(id))?.completed_at).not.toBeNull();
  });

  // BullMQ fails a job whose lock was lost: the attempt is told to stop, and it settles nothing.
  it("stops an attempt whose renewal finds its lease gone, and settles nothing for it", async () => {
    const entered = Promise.withResolvers<void>();
    let signal: AbortSignal | undefined;
    const kinds: Record<string, JobKind> = {
      "test-lost": {
        maxAttempts: 3,
        // A renewal every tenth of a second, and a time limit far past the test.
        leaseSeconds: 0.3,
        timeoutSeconds: 60,
        perform(_job, view) {
          signal = view.signal;
          entered.resolve();
          return new Promise<void>((resolve) =>
            view.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        },
      },
    };
    // Its renewals keep the time it claimed at, so none can move the lease past maintenance's
    // cut-off: with the shared clock, a renewal that lands after the advance, between maintenance's
    // listing and its settle, rightly keeps the job for its live holder, which then runs to its time
    // limit, and the test would read "too long" a minute later.
    const claimedAt = h.clock.now();
    const worker = workerFor("lost", kinds, { clock: { now: () => claimedAt } });
    const other = workerFor("lost-maintenance", kinds);
    const id = await add("test-lost");
    const running = worker.runOnce();
    await entered.promise;
    // Another worker settles the lease as lapsed; the next renewal finds it gone.
    h.clock.advance(1000);
    await other.maintenance();
    await running;
    expect(signal?.aborted).toBe(true);
    expect(await jobRow(id)).toMatchObject({
      attempts: 1,
      completed_at: null,
      locked_by: null,
      last_error: ENDED.stopped,
    });
  });

  it("rolls back what an attempt cut off by its time limit was writing, so its work never commits after it was settled", async () => {
    const ended = Promise.withResolvers<"committed" | "rolled back">();
    const worker = workerFor("cut-commit", {
      "test-cut-writes": {
        maxAttempts: 2,
        leaseSeconds: 60,
        timeoutSeconds: 0.2,
        async handler(ctx) {
          ctx.afterCommit(async () => ended.resolve("committed"));
          ctx.onRollback(async () => ended.resolve("rolled back"));
          await new Promise((r) => setTimeout(r, 600));
          await enqueue(ctx.tx, scopeOf(ctx), { kind: "test-cut-marker", payload: {} });
        },
      },
    });
    const id = await add("test-cut-writes");
    await worker.runOnce();
    expect((await jobRow(id))?.last_error).toBe(ENDED.tooLong);
    expect(await ended.promise).toBe("rolled back");
    const markers = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM jobs WHERE kind = 'test-cut-marker'`),
    );
    expect(markers).toEqual([]);
  });
  it("queues one disposal a day per Organization while another maintenance pass is queueing it", async () => {
    // Runtime audit R1-15: the check and the enqueue were separate, so two passes both queued it.
    h.clock.advance(2 * 24 * 3_600_000);
    const now = h.clock.now();
    const org = h.organization.organizationId;
    const key = `dispose-material:${now.toISOString().slice(0, 10)}`;
    const locked = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // Another replica's pass, between its check and its commit, whose job already ran.
    const other = h.sql("admin", async (tx) => {
      expect(await tryLockTx(tx, "daily-job", `${org}:${key}`)).toBe(true);
      await tx.execute(sql`INSERT INTO jobs (id, organization_id, kind, payload, key, run_at, completed_at, created_by_actor_id)
            VALUES (gen_random_uuid(), ${org}, 'dispose-material', '{}', ${key}, now(), now(), ${h.people.admin.id})`);
      locked.resolve();
      await held.promise;
    });
    await locked.promise;
    const failed: unknown[] = [];
    await startDisposals(h.db, now, (error) => failed.push(error));
    held.resolve();
    await other;
    expect(failed).toEqual([]);
    const made = await h.sql("admin", (tx) =>
      rows(tx, sql`SELECT id FROM jobs WHERE organization_id = ${org} AND key = ${key}`),
    );
    expect(made).toHaveLength(1);
  });

  it("leaves jobs of unknown kinds for another worker", async () => {
    const id = await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id) VALUES (gen_random_uuid(), ${h.organization.organizationId}, 'future-kind', '{}', ${h.clock.now()}, ${h.people.admin.id}) RETURNING id`,
      ),
    );
    const jobId = (id.rows[0] as { id: string }).id;
    await h.drain();
    const row = await h.sql("admin", (tx) =>
      rows<{ locked_by: string | null; completed_at: Date | null }>(
        tx,
        sql`SELECT locked_by, completed_at FROM jobs WHERE id = ${jobId}`,
      ),
    );
    expect(row[0]).toEqual({ locked_by: null, completed_at: null });
    const worker = h.service.worker({
      id: "w2",
      kinds: { "future-kind": { maxAttempts: 1, leaseSeconds: 10, handler: async () => {} } },
    });
    await h.drain(worker);
    const done = await h.sql("admin", (tx) =>
      rows<{ completed_at: Date | null }>(
        tx,
        sql`SELECT completed_at FROM jobs WHERE id = ${jobId}`,
      ),
    );
    expect(done[0]?.completed_at).toBeTruthy();
  });
});
