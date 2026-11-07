import { setTimeout as sleep } from "node:timers/promises";
import { uuidv7 } from "@ofrecord/db/ids";
import { PortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { notFound, ServiceError } from "../errors.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { jobById } from "../testing/jobs.ts";
import { statementsRunBy } from "../testing/statements.ts";
import { DISPATCH_JOB, dispatchFollower } from "../webhooks/dispatch-queue.ts";
import type { JobKind } from "./kind.ts";
import { rebuildProjections, reprojectOpenCases } from "./kinds/rebuild-projections.ts";
import {
  claim,
  complete,
  enqueue,
  enqueueSelect,
  fail,
  lapsedBefore,
  lapsedLeases,
  renew,
} from "./queue.ts";
import { createWorker, ENDED, type WorkerOptions } from "./worker.ts";

/**
 * How many more times enqueuing a `record-job-failure` follow-up throws, to test the fallback, and
 * whether a worker session bound to an Organization's System Actor fails to open (`binding`).
 */
const faults = vi.hoisted(() => ({ followUp: 0, binding: false }));
vi.mock("../session/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session/index.ts")>();
  return {
    ...actual,
    withSession: (...args: Parameters<typeof actual.withSession>) => {
      const session = args[1] as { worker?: boolean; actorId?: string };
      if (faults.binding && session.worker && session.actorId)
        return Promise.reject(new Error("The session could not be bound."));
      return actual.withSession(...args);
    },
  };
});
vi.mock("./queue.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./queue.ts")>();
  return {
    ...actual,
    enqueueAll: async (...args: Parameters<typeof actual.enqueueAll>) => {
      if (args[2].some((j) => j.kind === "record-job-failure") && faults.followUp > 0) {
        faults.followUp--;
        throw new Error("The follow-up could not be written.");
      }
      return actual.enqueueAll(...args);
    },
  };
});

/** The queue, with the behaviours pg-boss and graphile-worker prove in their suites (DECISIONS.md). */
describe.skipIf(!hasDatabase())("job queue", () => {
  let h: Harness;
  const scope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  const workerSession = { worker: true };
  const add = (
    kind: string,
    payload: Record<string, unknown> = {},
    extra: { key?: string; runAt?: Date } = {},
  ) => h.sql("admin", (tx) => enqueue(tx, scope(), { kind, payload, ...extra }));
  /** A worker over test kinds. */
  const workerFor = (
    id: string,
    kinds: Record<string, JobKind>,
    extra: Partial<WorkerOptions> = {},
  ) => createWorker({ ...h.deps, kinds, id, ...extra });

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("enqueues inside the caller's transaction, so a rolled-back transaction leaves no job", async () => {
    await expect(
      withSession(h.db, h.caller("admin").session, async (tx) => {
        await enqueue(tx, scope(), { kind: "test-noop", payload: { n: 1 } });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    const found = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT id FROM jobs WHERE kind = 'test-noop'`),
    );
    expect(found.rowCount).toBe(0);
  });

  it("dedupes pending work by key and accepts the key again once the job completed", async () => {
    const first = await add("test-keyed", { n: 1 }, { key: "k1" });
    const second = await add("test-keyed", { n: 2 }, { key: "k1" });
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    const job = (
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "w", now: h.clock.now(), limit: 50 }),
      )
    ).find((j) => j.id === first);
    expect(job?.id).toBe(first);
    await withSession(h.db, workerSession, (tx) =>
      complete(tx, { jobId: first as string, workerId: "w", attempt: 1, now: h.clock.now() }),
    );
    const third = await add("test-keyed", { n: 3 }, { key: "k1" });
    expect(third).toBeTruthy();
  });

  // graphile-worker's `replace` key mode: a job that has started read the world before this change,
  // so it must not swallow it; one that has not will read it when it runs.
  it("merges work under a key while it waits, and queues it again behind one already running", async () => {
    const pending = { key: "repair:1", keyMode: "waiting" as const };
    const add2 = (n: number) =>
      h.sql("admin", (tx) =>
        enqueue(tx, scope(), { kind: "test-merged", payload: { n }, ...pending }),
      );
    const first = await add2(1);
    expect(await add2(2)).toBeNull();
    const claimed = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 50, kinds: ["test-merged"] }),
    );
    expect(claimed.map((j) => j.id)).toEqual([first]);
    const again = await add2(3);
    expect(again).toBeTruthy();
    expect(await add2(4)).toBeNull();
    const running = await h.sql("admin", (tx) => jobById(tx, first as string));
    expect(running?.key).toBeNull();
    expect(running?.locked_by).toBe("w");
  });

  // Runtime audit R1-1: a merge into a job not yet claimed must hold it until the writer commits,
  // or a worker claims it, reads the world without the write, and nothing is left to read it.
  // Driven through the queue, a projection rebuild's key, and the webhooks dispatch's key.
  const mergeRace = async (kind: string, enqueueIt: (tx: Tx) => Promise<unknown>) => {
    const marker = `test-merge-marker-${kind}`;
    await h.sql("admin", (tx) => enqueueIt(tx));
    const [first] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM jobs WHERE kind = ${kind} AND completed_at IS NULL AND locked_at IS NULL`,
      ),
    );
    const merged = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const writer = withSession(h.db, h.caller("admin").session, async (tx) => {
      await enqueueIt(tx);
      await tx.execute(sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id)
                           VALUES (${uuidv7()}, ${h.organization.organizationId}, ${marker}, '{}', now(), ${h.people.admin.id})`);
      merged.resolve();
      await gate.promise;
    });
    try {
      await merged.promise;
      // While the write is open the merged job is passed by, not claimed without the write.
      const during = await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "w", now: h.clock.now(), limit: 5, kinds: [kind] }),
      );
      expect(during).toEqual([]);
    } finally {
      gate.resolve();
      await writer;
    }
    const after = await withSession(h.db, workerSession, async (tx) => ({
      claimed: await claim(tx, { workerId: "w", now: h.clock.now(), limit: 5, kinds: [kind] }),
      seen: await rows(tx, sql`SELECT id FROM jobs WHERE kind = ${marker}`),
    }));
    expect(after.claimed.map((j) => j.id)).toEqual([first?.id]);
    expect(after.seen).toHaveLength(1);
    // Nothing of the race is left for other tests' workers to run.
    await withSession(h.db, workerSession, (tx) =>
      tx.execute(
        sql`UPDATE jobs SET completed_at = ${h.clock.now()}, locked_at = NULL, locked_by = NULL
             WHERE kind IN (${kind}, ${marker}) AND completed_at IS NULL`,
      ),
    );
  };

  it("holds a waiting job a write merged into until the write commits, so its run reads the write", async () => {
    await mergeRace("test-merge-race", (tx) =>
      enqueue(tx, scope(), {
        kind: "test-merge-race",
        payload: {},
        key: "merge-race",
        keyMode: "waiting",
      }),
    );
  });

  it("holds a projection rebuild a grant's change merged into until the change commits", async () => {
    const caseId = uuidv7();
    await mergeRace(rebuildProjections.name, (tx) =>
      rebuildProjections.enqueue(tx, scope(), { case_id: caseId }),
    );
  });

  it("holds the webhooks dispatch a write merged into until the write commits", async () => {
    const made = await h.run<{ id: string }>("create-webhook", "admin", {
      url: "http://127.0.0.1:9/hook",
    });
    try {
      await withSession(h.db, workerSession, (tx) =>
        tx.execute(
          sql`UPDATE jobs SET completed_at = ${h.clock.now()} WHERE kind = ${DISPATCH_JOB} AND completed_at IS NULL`,
        ),
      );
      await mergeRace(DISPATCH_JOB, (tx) =>
        dispatchFollower.queue(tx, scope(), { caseIds: [], recordIds: [], deliverable: true }),
      );
    } finally {
      await h.run("delete-webhook", "admin", { webhook_id: made.id });
    }
  });

  // Runtime audit R2-11: a fan-out enqueues in SQL, from a query, merging keys as `enqueueAll` does.
  it("enqueues from a query one job per key, merging into a waiting one and queuing behind a claimed one", async () => {
    const kind = "test-set-enqueue";
    const source = sql`SELECT * FROM (VALUES ('{"n":1}'::jsonb, 'set:a'), ('{"n":2}'::jsonb, 'set:a'),
                                             ('{"n":3}'::jsonb, 'set:b')) AS v(payload, key)`;
    const enqueueSet = () =>
      h.sql("admin", (tx) => enqueueSelect(tx, scope(), { kind, source, keyMode: "waiting" }));
    const pending = () =>
      h.sql("admin", (tx) =>
        rows<{ id: string; key: string | null; locked: boolean }>(
          tx,
          sql`SELECT id, key, locked_at IS NOT NULL AS locked FROM jobs
               WHERE kind = ${kind} AND completed_at IS NULL ORDER BY key, id`,
        ),
      );
    // A key the source yields twice is one job.
    expect(await enqueueSet()).toBe(2);
    expect((await pending()).map((j) => j.key)).toEqual(["set:a", "set:b"]);
    // Again while both wait: both merge.
    expect(await enqueueSet()).toBe(2);
    expect(await pending()).toHaveLength(2);
    const [running] = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 1, kinds: [kind] }),
    );
    // Again with one running: it loses its key, a job queues behind it, and the other merges.
    expect(await enqueueSet()).toBe(2);
    const after = await pending();
    expect(after.filter((j) => j.locked).map((j) => [j.id, j.key])).toEqual([[running?.id, null]]);
    expect(after.filter((j) => !j.locked).map((j) => j.key)).toEqual(["set:a", "set:b"]);
    await withSession(h.db, workerSession, (tx) =>
      tx.execute(
        sql`UPDATE jobs SET completed_at = ${h.clock.now()}, locked_at = NULL, locked_by = NULL
             WHERE kind = ${kind} AND completed_at IS NULL`,
      ),
    );
  });

  it("holds a waiting job a query's enqueue merged into until the write commits", async () => {
    const kind = "test-set-race";
    await mergeRace(kind, (tx) =>
      enqueueSelect(tx, scope(), {
        kind,
        keyMode: "waiting",
        source: sql`SELECT '{}'::jsonb, 'set-race'`,
      }),
    );
  });

  it("claims due work by priority first, then by time", async () => {
    const earlier = new Date(h.clock.now().getTime() - 60_000);
    const background = await h.sql("admin", (tx) =>
      enqueue(tx, scope(), { kind: "test-ranked", payload: {}, runAt: earlier, priority: 1 }),
    );
    const waitedOn = await add("test-ranked");
    const [next] = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 1, kinds: ["test-ranked"] }),
    );
    expect(next?.id).toBe(waitedOn);
    const [then] = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 1, kinds: ["test-ranked"] }),
    );
    expect(then?.id).toBe(background);
  });

  it("claims work of one priority and one time in the order it was queued (review R3-N4)", async () => {
    const at = new Date(h.clock.now().getTime() - 30_000);
    const queued = await h.sql("admin", async (tx) => {
      const ids: string[] = [];
      for (let n = 0; n < 4; n++)
        ids.push(
          (await enqueue(tx, scope(), {
            kind: "test-tied",
            payload: { n },
            runAt: at,
            key: `tied-${n}-${at.getTime()}`,
          })) as string,
        );
      return ids;
    });
    const claimed: (string | undefined)[] = [];
    for (let n = 0; n < 4; n++) {
      const [next] = await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "w", now: h.clock.now(), limit: 1, kinds: ["test-tied"] }),
      );
      claimed.push(next?.id);
    }
    expect(claimed).toEqual(queued);
  });

  it("never lets two workers claim the same job", async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, (_, i) => add("test-race", { i })));
    const [a, b, c] = await Promise.all(
      ["a", "b", "c"].map((w) =>
        withSession(h.db, workerSession, (tx) =>
          claim(tx, { workerId: w, now: h.clock.now(), limit: 6 }),
        ),
      ),
    );
    const all = [...(a ?? []), ...(b ?? []), ...(c ?? [])];
    const claimed = all.filter((j) => j.kind === "test-race").map((j) => j.id);
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(claimed.sort()).toEqual((ids as string[]).sort());
    for (const j of all) expect(j.attempts).toBe(1);
  });

  it("does not run a job before its time", async () => {
    const later = new Date(h.clock.now().getTime() + 60_000);
    const id = await add("test-later", {}, { runAt: later });
    const now = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 10 }),
    );
    expect(now.map((j) => j.id)).not.toContain(id);
    const then = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: later, limit: 10 }),
    );
    expect(then.map((j) => j.id)).toContain(id);
  });

  it("claims only the named Organizations' jobs when it is given them", async () => {
    const id = await add("test-own", {});
    const elsewhere = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "w", now: h.clock.now(), limit: 50, organizations: [uuidv7()] }),
    );
    expect(elsewhere.map((j) => j.id)).not.toContain(id);
    const own = await withSession(h.db, workerSession, (tx) =>
      claim(tx, {
        workerId: "w",
        now: h.clock.now(),
        limit: 50,
        organizations: [h.organization.organizationId],
      }),
    );
    expect(own.map((j) => j.id)).toContain(id);
    expect(new Set(own.map((j) => j.organization_id))).toEqual(
      new Set([h.organization.organizationId]),
    );
  });

  it("keeps a renewed lease past its length, and lets only its holder renew it", async () => {
    const id = (await add("test-lease")) as string;
    const claimed = await withSession(h.db, workerSession, (tx) =>
      claim(tx, { workerId: "busy", now: h.clock.now(), limit: 50 }),
    );
    expect(claimed.map((j) => j.id)).toContain(id);
    const at = (minutes: number) => new Date(h.clock.now().getTime() + minutes * 60_000);
    const renewed = await withSession(h.db, workerSession, async (tx) => ({
      holder: await renew(tx, { jobId: id, workerId: "busy", attempt: 1, now: at(9) }),
      other: await renew(tx, { jobId: id, workerId: "someone", attempt: 1, now: at(9) }),
    }));
    expect(renewed).toEqual({ holder: true, other: false });
    // Ten minutes after the claim, but one after the renewal: a one-minute-and-a-half lease holds.
    const lapsed = await withSession(h.db, workerSession, (tx) =>
      lapsedLeases(tx, {
        before: lapsedBefore({ now: at(10), leaseSeconds: 90 }),
        kind: "test-lease",
      }),
    );
    expect(lapsed.map((j) => j.id)).not.toContain(id);
    expect((await h.sql("admin", (tx) => jobById(tx, id)))?.locked_by).toBe("busy");
    await withSession(h.db, workerSession, (tx) =>
      complete(tx, { jobId: id, workerId: "busy", attempt: 1, now: at(10) }),
    );
  });

  it("settles a lapsed lease as a failed attempt, and a settle from the worker that lost it changes nothing", async () => {
    const id = (await add("test-lease")) as string;
    const mine = (
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "slow", now: h.clock.now(), limit: 50 }),
      )
    ).find((j) => j.id === id);
    expect(mine?.id).toBe(id);
    const later = new Date(h.clock.now().getTime() + 11 * 60_000);
    const before = lapsedBefore({ now: later, leaseSeconds: 600 });
    const settled = await withSession(h.db, workerSession, async (tx) => {
      const lapsed = await lapsedLeases(tx, { before, kind: "test-lease" });
      expect(lapsed.find((j) => j.id === id)?.locked_by).toBe("slow");
      return fail(tx, {
        jobId: id,
        workerId: "slow",
        attempt: 1,
        now: later,
        error: ENDED.stopped,
        maxAttempts: 5,
        lapsedBefore: before,
      });
    });
    expect(settled).toBe("retried");
    // Tried again after the backoff, as a thrown error is.
    const row = await h.sql("admin", (tx) => jobById(tx, id));
    expect(row?.last_error).toBe(ENDED.stopped);
    expect(new Date(row?.run_at as Date).getTime()).toBeGreaterThan(later.getTime());
    const after = new Date(later.getTime() + 3_600_000);
    const again = (
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "fast", now: after, limit: 50 }),
      )
    ).find((j) => j.id === id);
    expect(again?.id).toBe(id);
    expect(again?.attempts).toBe(2);
    const stale = await withSession(h.db, workerSession, (tx) =>
      complete(tx, { jobId: id, workerId: "slow", attempt: 1, now: after }),
    );
    expect(stale).toBe(false);
    expect((await h.sql("admin", (tx) => jobById(tx, id)))?.locked_by).toBe("fast");
    expect(
      await withSession(h.db, workerSession, (tx) =>
        fail(tx, {
          jobId: id,
          workerId: "slow",
          attempt: 1,
          now: after,
          error: "late",
          maxAttempts: 5,
        }),
      ),
    ).toBe("ignored");
    // A lease its holder renewed after the cut is not settled as lapsed.
    expect(
      await withSession(h.db, workerSession, (tx) =>
        fail(tx, {
          jobId: id,
          workerId: "fast",
          attempt: 2,
          now: after,
          error: ENDED.stopped,
          maxAttempts: 5,
          lapsedBefore: before,
        }),
      ),
    ).toBe("ignored");
    expect(
      await withSession(h.db, workerSession, (tx) =>
        complete(tx, { jobId: id, workerId: "fast", attempt: 2, now: after }),
      ),
    ).toBe(true);
  });

  // pg-boss fails a job whose heartbeat stopped; a job that kills its worker every time runs out.
  it("counts a lapsed lease as an attempt, and records the failure once its attempts run out", async () => {
    const kinds: Record<string, JobKind> = {
      "test-dies": { maxAttempts: 2, leaseSeconds: 60, async handler() {} },
    };
    const worker = workerFor("maintains", kinds);
    const id = (await add("test-dies")) as string;
    const dies = async () => {
      const claimed = await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "dead", now: h.clock.now(), limit: 1, kinds: ["test-dies"] }),
      );
      expect(claimed.map((j) => j.id)).toEqual([id]);
      // The lease is never renewed: the worker holding it is gone.
      h.clock.advance(61_000);
      await worker.maintenance();
    };
    await dies();
    const retried = await h.sql("admin", (tx) => jobById(tx, id));
    expect(retried).toMatchObject({ attempts: 1, completed_at: null, locked_by: null });
    expect(retried?.last_error).toBe(ENDED.stopped);
    h.clock.advance(3_600_000);
    await dies();
    const ended = await h.sql("admin", (tx) => jobById(tx, id));
    expect(ended?.attempts).toBe(2);
    expect(ended?.completed_at).not.toBeNull();
    expect(ended?.last_error).toBe(ENDED.stopped);
    const followUps = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM jobs WHERE kind = 'record-job-failure' AND payload->>'job_id' = ${id}`,
      ),
    );
    expect(followUps).toHaveLength(1);
    await worker.runOnce();
    expect((await failedAudits(id)).map((a) => a.detail)).toEqual([
      { kind: "test-dies", attempts: 2, error: ENDED.stopped },
    ]);
  });

  it("retries with a growing, capped backoff and completes with its error when attempts run out", async () => {
    const id = (await add("test-fail")) as string;
    let previous = h.clock.now().getTime();
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt++) {
      const at = new Date(previous);
      const job = (
        await withSession(h.db, workerSession, (tx) =>
          claim(tx, { workerId: "w", now: at, limit: 50 }),
        )
      ).find((j) => j.id === id);
      expect(job?.id).toBe(id);
      const outcome = await withSession(h.db, workerSession, (tx) =>
        fail(tx, {
          jobId: id,
          workerId: "w",
          attempt: attempt,
          now: at,
          error: `boom ${attempt}`,
          maxAttempts: 3,
        }),
      );
      const row = await h.sql("admin", (tx) => jobById(tx, id));
      if (attempt < 3) {
        expect(outcome).toBe("retried");
        const delay = (new Date(row?.run_at as Date).getTime() - at.getTime()) / 1000;
        delays.push(delay);
        expect(delay).toBeGreaterThanOrEqual(5 * 2 ** attempt * 0.5 - 0.01);
        expect(delay).toBeLessThanOrEqual(5 * 2 ** attempt);
        previous = new Date(row?.run_at as Date).getTime() + 1;
      } else {
        expect(outcome).toBe("failed");
        expect(row?.completed_at).not.toBeNull();
        expect(row?.last_error).toBe("boom 3");
      }
    }
    expect(delays[1]).toBeGreaterThan(delays[0] as number);
    // Far into its attempts, the wait is capped at an hour.
    const late = (await add("test-fail")) as string;
    await withSession(h.db, workerSession, async (tx) => {
      await tx.execute(sql`UPDATE jobs SET attempts = 20, locked_by = 'w' WHERE id = ${late}`);
      const at = h.clock.now();
      await fail(tx, {
        jobId: late,
        workerId: "w",
        attempt: 20,
        now: at,
        error: "boom",
        maxAttempts: 30,
      });
    });
    const capped = await h.sql("admin", (tx) => jobById(tx, late));
    expect(capped?.run_at).toEqual(new Date(h.clock.now().getTime() + 3_600_000));
  });

  it("runs handlers as the organization's system actor, at least once, and audits a final failure", async () => {
    const effects: string[] = [];
    let attempts = 0;
    const kinds: Record<string, JobKind> = {
      "test-effect": {
        maxAttempts: 2,
        leaseSeconds: 60,
        async handler(ctx, job) {
          effects.push(`${ctx.actor.kind}:${job.payload.n}`);
          attempts += 1;
          if (attempts === 1) throw new Error("flaky");
        },
      },
      "test-dead": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("always");
        },
      },
    };
    const worker = workerFor("effects", kinds);
    await add("test-effect", { n: 7 });
    await add("test-dead");
    expect(await worker.runOnce()).toBe(2);
    expect(effects).toEqual(["system:7"]);
    h.clock.advance(120_000);
    // The retry, and the follow-up that records the dead job's failure.
    expect(await worker.runOnce()).toBe(2);
    expect(effects).toEqual(["system:7", "system:7"]);
    const audits = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT detail FROM audit_events WHERE kind = 'job_failed'`),
    );
    expect(audits.rows.map((r) => (r.detail as { error: string }).error)).toContain("always");
    const dead = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT completed_at, last_error FROM jobs WHERE kind = 'test-dead'`),
    );
    expect(dead.rows[0]?.completed_at).toBeTruthy();
    expect(dead.rows[0]?.last_error).toBe("always");
  });

  /** The `job_failed` audits of one job. */
  const failedAudits = (jobId: string) =>
    h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${jobId}`,
      ),
    );
  const jobsOfKind = (kind: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string; completed_at: Date | null; last_error: string | null }>(
        tx,
        sql`SELECT id, completed_at, last_error FROM jobs WHERE kind = ${kind}`,
      ),
    );

  it("completes at once with its error on a failure trying again will not change, and waits as long as a provider asked", async () => {
    const at = h.clock.now();
    const settle = async (extra: { final?: boolean; notBefore?: Date }) => {
      const id = (await add("test-fail")) as string;
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "w", now: at, limit: 50 }),
      );
      const outcome = await withSession(h.db, workerSession, (tx) =>
        fail(tx, {
          jobId: id,
          workerId: "w",
          attempt: 1,
          now: at,
          error: "x",
          maxAttempts: 5,
          ...extra,
        }),
      );
      return { outcome, row: await h.sql("admin", (tx) => jobById(tx, id)) };
    };
    const final = await settle({ final: true });
    expect(final.outcome).toBe("failed");
    expect(final.row?.completed_at).not.toBeNull();
    const asked = new Date(at.getTime() + 30 * 60_000);
    const waited = await settle({ notBefore: asked });
    expect(waited.outcome).toBe("retried");
    expect(waited.row?.run_at).toEqual(asked);
    // A wait shorter than the backoff leaves the backoff's.
    const short = await settle({ notBefore: new Date(at.getTime() + 1) });
    expect(new Date(short.row?.run_at as Date).getTime()).toBeGreaterThanOrEqual(
      at.getTime() + 5000,
    );
  });

  it("asks a job again for a failure a later try can clear, and never for one it cannot", async () => {
    const thrown: Record<string, () => Error> = {
      "access-revoked": () => new PortError("access_revoked", "The key no longer works."),
      "not-consented": () => new PortError("not_consented", "The tenant has not consented."),
      "invalid-request": () =>
        new PortError("invalid_request", "The API answered 400.", { status: 400 }),
      gone: () => new PortError("gone", "The conversation is gone."),
      "not-found": () => notFound(),
      "plain-error": () => new Error("The network dropped."),
      "retired-key": () => new PortError("retired_key", "The key was retired mid-package."),
      conflict: () => new ServiceError("conflict", "Another write won."),
      "rate-limited": () =>
        new PortError("rate_limited", "The API answered 429.", {
          status: 429,
          retryAfterMs: 20 * 60_000,
        }),
      // An adapter's own refusal class that names a wait, as Slack's does.
      "own-refusal": () =>
        Object.assign(new PortError("rate_limited", "Slack answered 429."), {
          retryAfterMs: 10 * 60_000,
        }),
      // A wait that is no instant to wait until leaves the backoff's own.
      "nan-wait": () =>
        Object.assign(new PortError("rate_limited", "x"), { retryAfterMs: Number.NaN }),
      "endless-wait": () =>
        Object.assign(new PortError("rate_limited", "x"), {
          retryAfterMs: Number.POSITIVE_INFINITY,
        }),
      "checks-wait": () =>
        new Error("The model did not answer. The job tries again.", {
          cause: new PortError("rate_limited", "The API answered 429.", {
            status: 429,
            retryAfterMs: 2 * 3_600_000,
          }),
        }),
    };
    const kinds = Object.fromEntries(
      Object.entries(thrown).map(([name, error]) => [
        `test-thrown-${name}`,
        {
          maxAttempts: 5,
          leaseSeconds: 60,
          async handler() {
            throw error();
          },
        } satisfies JobKind,
      ]),
    );
    const worker = workerFor("thrown", kinds);
    for (const name of Object.keys(thrown)) await add(`test-thrown-${name}`);
    const started = h.clock.now().getTime();
    const drain = async () => {
      while ((await worker.runOnce()) > 0);
    };
    await drain();
    const state = async (name: string) => (await jobsOfKind(`test-thrown-${name}`))[0];
    for (const name of [
      "access-revoked",
      "not-consented",
      "invalid-request",
      "gone",
      "not-found",
    ]) {
      const job = await state(name);
      expect(job?.completed_at, name).toBeTruthy();
    }
    for (const name of [
      "plain-error",
      "retired-key",
      "conflict",
      "rate-limited",
      "own-refusal",
      "checks-wait",
    ])
      expect((await state(name))?.completed_at, name).toBeNull();
    const runAt = async (name: string) =>
      new Date(
        (
          await h.sql("admin", (tx) =>
            rows<{ run_at: Date }>(
              tx,
              sql`SELECT run_at FROM jobs WHERE kind = ${`test-thrown-${name}`}`,
            ),
          )
        )[0]?.run_at as Date,
      ).getTime() - started;
    expect(await runAt("rate-limited")).toBe(20 * 60_000);
    expect(await runAt("own-refusal")).toBe(10 * 60_000);
    for (const name of ["nan-wait", "endless-wait"]) {
      expect((await state(name))?.last_error, name).toBe("x");
      expect(await runAt(name), name).toBeLessThanOrEqual(10_000);
    }
    // A wait past an hour is held to the hour.
    expect(await runAt("checks-wait")).toBe(3_600_000);
    // The failures trying again will not change are recorded once, as when attempts run out.
    h.clock.advance(60_000);
    await drain();
    const recorded = await h.sql("admin", (tx) =>
      rows<{ kind: string }>(
        tx,
        sql`SELECT detail->>'kind' AS kind FROM audit_events WHERE kind = 'job_failed' AND detail->>'kind' LIKE 'test-thrown-%'`,
      ),
    );
    expect(recorded.map((r) => r.kind).sort()).toEqual(
      ["access-revoked", "gone", "invalid-request", "not-consented", "not-found"].map(
        (n) => `test-thrown-${n}`,
      ),
    );
    await withSession(h.db, workerSession, (tx) =>
      tx.execute(sql`DELETE FROM jobs WHERE kind LIKE 'test-thrown-%'`),
    );
  });

  it("stores an error with a NUL character without it, completes the job, and records it once", async () => {
    const worker = workerFor("nul", {
      "test-nul": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("bad\u0000byte");
        },
      },
    });
    const id = (await add("test-nul")) as string;
    await worker.runOnce();
    h.clock.advance(120_000);
    await worker.runOnce();
    const [job] = await jobsOfKind("test-nul");
    expect(job?.completed_at).toBeTruthy();
    expect(job?.last_error).toBe("badbyte");
    const audits = await failedAudits(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.detail.error).toBe("badbyte");
  });

  it("settles the job alone and audits it inline when the follow-up cannot be written", async () => {
    const worker = workerFor("no-follow-up", {
      "test-no-follow-up": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("always");
        },
      },
    });
    const id = (await add("test-no-follow-up")) as string;
    faults.followUp = 1;
    try {
      await worker.runOnce();
    } finally {
      faults.followUp = 0;
    }
    const [job] = await jobsOfKind("test-no-follow-up");
    expect(job?.completed_at).toBeTruthy();
    expect(job?.last_error).toBe("always");
    const followUps = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM jobs WHERE kind = 'record-job-failure' AND payload->>'job_id' = ${id}`,
      ),
    );
    expect(followUps).toEqual([]);
    const audits = await failedAudits(id);
    expect(audits.map((a) => a.detail)).toEqual([
      {
        kind: "test-no-follow-up",
        attempts: 1,
        error: "always",
        record_error: "The follow-up could not be written.",
      },
    ]);
    h.clock.advance(120_000);
    await worker.runOnce();
    expect(await failedAudits(id)).toHaveLength(1);
  });

  /** The `brief.changed` events about `subject`, as the System reads them (web-5b2 review). */
  const endsAbout = (subject: string) =>
    h.sql("system", (tx) =>
      rows<{ type: string }>(tx, sql`SELECT type FROM events WHERE subject_id = ${subject}`),
    );
  /** A job kind that tells of its end, about `subject`, as a brief does. */
  const tellsEnd = (subject: string, handler: () => Promise<void>): JobKind => ({
    maxAttempts: 1,
    leaseSeconds: 60,
    handler,
    ended: () => [
      {
        type: "brief.changed",
        subjectId: subject,
        projectId: null,
        payload: { actor_id: h.people.admin.id, meeting_id: null },
      },
    ],
  });

  it("tells of a failed job's end when only the last resort could settle it (web-5b2 review)", async () => {
    const subject = uuidv7();
    const worker = workerFor("ends-last-resort", {
      "test-ends-last-resort": tellsEnd(subject, async () => {
        throw new Error("always");
      }),
    });
    await add("test-ends-last-resort");
    faults.followUp = 1;
    try {
      await worker.runOnce();
    } finally {
      faults.followUp = 0;
    }
    const [job] = await jobsOfKind("test-ends-last-resort");
    expect(job?.completed_at).toBeTruthy();
    expect(await endsAbout(subject)).toEqual([{ type: "brief.changed" }]);
  });

  it("settles a failed job alone when no session can be bound to its System Actor, and runs it no more (web-5b2 review)", async () => {
    const subject = uuidv7();
    const errors: string[] = [];
    let runs = 0;
    const worker = workerFor(
      "ends-unbound",
      {
        "test-ends-unbound": tellsEnd(subject, async () => {
          runs++;
          throw new Error("always");
        }),
      },
      { onError: (where) => errors.push(where) },
    );
    await add("test-ends-unbound");
    faults.binding = true;
    try {
      await worker.runOnce();
      const [job] = await jobsOfKind("test-ends-unbound");
      expect(job?.completed_at).toBeTruthy();
      expect(job?.last_error).toBe("always");
      // Its end could not be told, which is said, and nothing settled it twice.
      expect(errors).toContain("worker: announce");
      expect(errors).not.toContain("worker: settle");
      h.clock.advance(120_000);
      await worker.runOnce();
      expect(runs).toBe(1);
    } finally {
      faults.binding = false;
    }
    expect(await endsAbout(subject)).toEqual([]);
  });

  it("completes a job once when no session can be bound to its System Actor, and runs it no more (web-5b2 review)", async () => {
    const subject = uuidv7();
    const errors: string[] = [];
    let runs = 0;
    // Attempts to spare, so a job left to lapse would run again.
    const worker = workerFor(
      "done-unbound",
      {
        "test-done-unbound": {
          ...tellsEnd(subject, async () => {
            runs++;
          }),
          maxAttempts: 3,
        },
      },
      { onError: (where) => errors.push(where) },
    );
    await add("test-done-unbound");
    faults.binding = true;
    try {
      await worker.runOnce();
      const [job] = await jobsOfKind("test-done-unbound");
      expect(job?.completed_at).toBeTruthy();
      expect(job?.last_error).toBeNull();
      expect(errors).toEqual(["worker: announce"]);
      h.clock.advance(120_000);
      await worker.runOnce();
      expect(runs).toBe(1);
    } finally {
      faults.binding = false;
    }
    expect(await endsAbout(subject)).toEqual([]);
  });

  it("completes a job whose end could not be told, saying why, and runs it no more (web-5b2 review)", async () => {
    const errors: string[] = [];
    let runs = 0;
    // A subject no events row takes, so writing the event fails.
    const worker = workerFor(
      "ends-unwritable",
      {
        "test-ends-unwritable": tellsEnd("not a uuid", async () => {
          runs++;
        }),
      },
      { onError: (where) => errors.push(where) },
    );
    await add("test-ends-unwritable");
    await worker.runOnce();
    const [job] = await jobsOfKind("test-ends-unwritable");
    expect(job?.completed_at).toBeTruthy();
    expect(job?.last_error).toBeNull();
    expect(errors).toEqual(["worker: announce"]);
    h.clock.advance(120_000);
    await worker.runOnce();
    expect(runs).toBe(1);
  });

  it("audits the failure itself when the follow-up that records it runs out of attempts", async () => {
    const worker = workerFor("bad-follow-up", {
      "test-bad-failure": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("always");
        },
        async failure() {
          throw new Error("The subject could not be read.");
        },
      },
    });
    const id = (await add("test-bad-failure")) as string;
    await worker.runOnce();
    // The follow-up's three attempts, each after its backoff.
    for (let round = 0; round < 3; round++) {
      h.clock.advance(10 * 60_000);
      await worker.runOnce();
    }
    const followUp = await h.sql("admin", (tx) =>
      rows<{ id: string; completed_at: Date | null; attempts: number }>(
        tx,
        sql`SELECT id, completed_at, attempts FROM jobs WHERE kind = 'record-job-failure' AND payload->>'job_id' = ${id}`,
      ),
    );
    expect(followUp).toHaveLength(1);
    expect(followUp[0]?.attempts).toBe(3);
    expect(followUp[0]?.completed_at).toBeTruthy();
    const audits = await failedAudits(id);
    expect(audits.map((a) => a.detail)).toEqual([
      {
        kind: "test-bad-failure",
        attempts: 1,
        error: "always",
        record_job_id: followUp[0]?.id,
        record_error: "The subject could not be read.",
      },
    ]);
  });

  it("stops gracefully after in-flight work, and its maintenance keeps failed jobs while deleting old successes and expired keys", async () => {
    let finished = false;
    const entered = Promise.withResolvers<void>();
    const kinds: Record<string, JobKind> = {
      "test-slow": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          entered.resolve();
          await sleep(200);
          finished = true;
        },
      },
      "test-kept": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          throw new Error("always");
        },
      },
    };
    const worker = workerFor("slow", kinds, { pollMs: 50 });
    const slow = (await add("test-slow")) as string;
    worker.start();
    // Stopped while the job runs, as a deploy stops a worker mid-job.
    await entered.promise;
    await worker.stop();
    expect(finished).toBe(true);
    const failed = (await add("test-kept")) as string;
    await worker.runOnce();

    // A success is kept for seven days.
    h.clock.advance(6 * 24 * 3_600_000);
    await worker.maintenance();
    expect(await h.sql("admin", (tx) => jobById(tx, slow))).toBeDefined();
    h.clock.advance(2 * 24 * 3_600_000);
    await worker.maintenance();
    expect(await h.sql("admin", (tx) => jobById(tx, slow))).toBeUndefined();
    expect(await h.sql("admin", (tx) => jobById(tx, failed))).toMatchObject({
      last_error: "always",
    });
  });

  it("drain runs again at once an attempt the busy database turned away, and keeps another failure's backoff", async () => {
    await h.installPurchaseRequest();
    const started = await h.startPurchase({ amount: "10", vendor: "Busy", reason: "Busy" });
    const later = new Date(h.clock.now().getTime() + 5_000);
    // Two attempts already failed, as the worker leaves them: one turned away, one failed for its own reason.
    const failed = async (error: string) =>
      (
        (
          await h.sql("admin", (tx) =>
            tx.execute(
              sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, attempts, last_error, created_by_actor_id)
                VALUES (gen_random_uuid(), ${h.organization.organizationId}, 'reevaluate-case',
                        ${JSON.stringify({ case_id: started.case.id, changed: [] })}::jsonb, ${later}, 1, ${error},
                        ${h.caller("admin").session.actorId})
                RETURNING id`,
            ),
          )
        ).rows[0] as { id: string }
      ).id;
    const busy = await failed("OfRecord is busy. Try again in a moment.");
    const own = await failed("The case changed. Try again.");
    await h.drain();
    const state = async (id: string) =>
      (
        await h.sql("admin", (tx) =>
          tx.execute(sql`SELECT completed_at, run_at FROM jobs WHERE id = ${id}`),
        )
      ).rows[0] as {
        completed_at: Date | null;
        run_at: Date;
      };
    expect((await state(busy)).completed_at).not.toBeNull();
    const kept = await state(own);
    expect(kept.completed_at).toBeNull();
    expect(new Date(kept.run_at).getTime()).toBe(later.getTime());
    // Left due, it runs as any job would, so later tests start from an empty queue.
    await h.sql("admin", (tx) =>
      tx.execute(sql`UPDATE jobs SET run_at = ${h.clock.now()} WHERE id = ${own}`),
    );
    await h.drain();
    // Its own deadline would otherwise fire in the next test.
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      reason: "Withdrawn.",
    });
  });

  it("fires a deadline once it has passed, and the overdue filters then show the case", async () => {
    await h.installPurchaseRequest();
    const started = await h.startPurchase({ amount: "10", vendor: "Pens", reason: "Pens" });
    await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    // A Case that ended before its deadline passed says nothing.
    const ended = await h.submittedPurchase({ vendor: "Ended" });
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: ended.id,
      reason: "Withdrawn.",
    });
    // Nothing fires before the deadline.
    await h.worker.runOnce();
    const none = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT id FROM events WHERE type = 'assignment.overdue'`),
    );
    expect(none.rowCount).toBe(0);
    h.clock.advance(73 * 3_600_000);
    // Drain: earlier tests left due jobs of other kinds behind.
    const ran = await h.drain();
    expect(ran).toBeGreaterThanOrEqual(1);
    const overdue = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT payload FROM events WHERE type = 'assignment.overdue'`),
    );
    expect(overdue.rowCount).toBe(1);
    const budget = await h.sql("admin", (tx) =>
      rows<{ id: string; due_at: Date; assignee_actor_id: string | null }>(
        tx,
        sql`SELECT a.id, cr.due_at, a.assignee_actor_id FROM case_requirements cr
              JOIN assignments a ON a.case_requirement_id = cr.id AND a.status = 'open'
             WHERE cr.case_id = ${started.case.id} AND cr.requirement_id = 'budget'`,
      ),
    );
    expect(overdue.rows[0]?.payload).toEqual({
      case_id: started.case.id,
      requirement_id: "budget",
      due_at: budget[0]?.due_at.toISOString(),
      assignment_ids: budget.map((a) => a.id),
      assignee_actor_ids: budget.map((a) => a.assignee_actor_id),
    });
    const listed = await h.run<{ items: { summary: { overdue: boolean } }[] }>(
      "list-cases",
      "reviewer",
      { project_id: h.organization.projectId, overdue: true },
    );
    expect(listed.items.some((c) => c.summary.overdue)).toBe(true);
    const mine = await h.run<{ items: { requirement_id: string }[] }>(
      "list-assignments",
      "reviewer",
      { mine: true, due: "overdue" },
    );
    expect(mine.items.map((a) => a.requirement_id)).toContain("budget");
  });

  it("really deletes an expired idempotency key in maintenance by the database clock and keeps a live one", async () => {
    const worker = workerFor("keys", {});
    // Expiry is judged by the database's clock, so the rows are placed against it, not the fake one.
    const insert = (name: string, expires: ReturnType<typeof sql>) =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, started_at, expires_at, created_by_actor_id)
              VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.people.admin.id}, ${`purge-${name}-${h.slug}`},
                      'create-document', encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), now() - interval '2 days', ${expires}, ${h.people.admin.id})`,
        ),
      );
    await insert("expired", sql`now() - interval '1 hour'`);
    await insert("fresh", sql`now() + interval '1 day'`);
    const stored = () =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`SELECT key FROM idempotency_keys WHERE key LIKE ${`purge-%-${h.slug}`} ORDER BY key`,
        ),
      );
    expect((await stored()).rowCount).toBe(2);
    const report = await worker.maintenance();
    expect(report?.keys).toBeGreaterThanOrEqual(1);
    expect((await stored()).rows.map((r) => r.key)).toEqual([`purge-fresh-${h.slug}`]);
  });
});

/**
 * Runtime audit R2-11: a Role grant's fan-out queued one rebuild per open Case by sending every id
 * through the process, as one jsonb parameter of 15 to 20 MB for 100,000 Cases. It runs in SQL now.
 */
describe.skipIf(!hasDatabase())("fanning out to every open case", () => {
  let h: Harness;
  let scope: { organizationId: string; actorId: string; now: Date };
  const workerSession = { worker: true };

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    scope = {
      organizationId: h.organization.organizationId,
      actorId: h.people.admin.id,
      now: h.clock.now(),
    };
  });
  afterAll(async () => {
    await h?.close();
  });

  it("fans a role change out to one rebuild per open Case without passing their ids through the process", async () => {
    await h.startPurchase({ amount: "300", vendor: "Fan-out one" });
    await h.startPurchase({ amount: "900", vendor: "Fan-out two" });
    const open = (
      await h.sql("admin", (tx) =>
        rows<{ id: string }>(tx, sql`SELECT id FROM cases WHERE final_state IS NULL ORDER BY id`),
      )
    ).map((c) => c.id);
    expect(open.length).toBeGreaterThanOrEqual(2);
    await withSession(h.db, workerSession, (tx) =>
      tx.execute(
        sql`UPDATE jobs SET completed_at = ${h.clock.now()}, locked_at = NULL, locked_by = NULL
             WHERE kind IN (${rebuildProjections.name}, ${reprojectOpenCases.name}) AND completed_at IS NULL`,
      ),
    );
    await h.sql("admin", (tx) => reprojectOpenCases.enqueue(tx, scope, { project_ids: null }));
    const fanOut = createWorker({
      ...h.deps,
      id: "w-fan-out",
      kinds: { [reprojectOpenCases.name]: reprojectOpenCases },
    });
    const statements = await statementsRunBy(h, () => fanOut.runOnce());
    const carried = statements.filter((s) =>
      open.some((id) => JSON.stringify(s.values).includes(id)),
    );
    expect(carried.map((s) => s.text)).toEqual([]);
    const queued = await h.sql("admin", (tx) =>
      rows<{ key: string }>(
        tx,
        sql`SELECT key FROM jobs WHERE kind = ${rebuildProjections.name} AND completed_at IS NULL ORDER BY key`,
      ),
    );
    expect(queued.map((j) => j.key)).toEqual(open.map((id) => `rebuild-projections:${id}`).sort());
  });
});
