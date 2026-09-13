import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withSession } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { claim, complete, enqueue, fail, jobById, reclaim } from "./queue.ts";
import { createWorker, type JobKind } from "./worker.ts";

/** The queue, with the behaviours pg-boss and graphile-worker prove in their suites (DECISIONS.md). */
describe.skipIf(!hasDatabase())("job queue", () => {
  let h: Harness;
  const scope = () => ({
    organizationId: h.organization.organizationId,
    by: h.people.admin.id,
    now: h.clock.now(),
  });
  const workerSession = { worker: true };
  const add = (
    kind: string,
    payload: Record<string, unknown> = {},
    extra: { key?: string; runAt?: Date } = {},
  ) => h.sql("admin", (tx) => enqueue(tx, scope(), { kind, payload, ...extra }));

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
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
      complete(tx, { jobId: first as string, workerId: "w", now: h.clock.now() }),
    );
    const third = await add("test-keyed", { n: 3 }, { key: "k1" });
    expect(third).toBeTruthy();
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

  it("reclaims an expired lease, and a settle from the worker that lost it changes nothing", async () => {
    const id = (await add("test-lease")) as string;
    const mine = (
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "slow", now: h.clock.now(), limit: 50 }),
      )
    ).find((j) => j.id === id);
    expect(mine?.id).toBe(id);
    const later = new Date(h.clock.now().getTime() + 11 * 60_000);
    const released = await withSession(h.db, workerSession, (tx) =>
      reclaim(tx, { now: later, leaseSeconds: 600 }),
    );
    expect(released).toBeGreaterThanOrEqual(1);
    const again = (
      await withSession(h.db, workerSession, (tx) =>
        claim(tx, { workerId: "fast", now: later, limit: 50 }),
      )
    ).find((j) => j.id === id);
    expect(again?.id).toBe(id);
    expect(again?.attempts).toBe(2);
    const stale = await withSession(h.db, workerSession, (tx) =>
      complete(tx, { jobId: id, workerId: "slow", now: later }),
    );
    expect(stale).toBe(false);
    const row = await h.sql("admin", (tx) => jobById(tx, id));
    expect(row?.locked_by).toBe("fast");
    expect(row?.completed_at).toBeNull();
    expect(
      await withSession(h.db, workerSession, (tx) =>
        fail(tx, { jobId: id, workerId: "slow", now: later, error: "late", maxAttempts: 5 }),
      ),
    ).toBe("ignored");
    expect(
      await withSession(h.db, workerSession, (tx) =>
        complete(tx, { jobId: id, workerId: "fast", now: later }),
      ),
    ).toBe(true);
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
          now: at,
          error: `boom ${attempt}`,
          maxAttempts: 3,
          baseDelaySeconds: 10,
          maxDelaySeconds: 60,
        }),
      );
      const row = await h.sql("admin", (tx) => jobById(tx, id));
      if (attempt < 3) {
        expect(outcome).toBe("retried");
        const delay = (new Date(row?.run_at as Date).getTime() - at.getTime()) / 1000;
        delays.push(delay);
        expect(delay).toBeGreaterThanOrEqual(10 * 2 ** attempt * 0.5 - 0.01);
        expect(delay).toBeLessThanOrEqual(60);
        previous = new Date(row?.run_at as Date).getTime() + 1;
      } else {
        expect(outcome).toBe("failed");
        expect(row?.completed_at).not.toBeNull();
        expect(row?.last_error).toBe("boom 3");
      }
    }
    expect(delays[1]).toBeGreaterThan(delays[0] as number);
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
    const worker = createWorker({
      db: h.db,
      ports: h.ports.ports,
      clock: h.clock,
      defaults: { require_sign_in_for_decisions: false, mcp_tier4_enabled: true },
      kinds,
      id: "effects",
    });
    await add("test-effect", { n: 7 });
    await add("test-dead");
    expect(await worker.runOnce()).toBe(2);
    expect(effects).toEqual(["system:7"]);
    h.clock.advance(120_000);
    expect(await worker.runOnce()).toBe(1);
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

  it("stops gracefully after in-flight work, and its maintenance keeps failed jobs while deleting old successes and expired keys", async () => {
    let finished = false;
    const kinds: Record<string, JobKind> = {
      "test-slow": {
        maxAttempts: 1,
        leaseSeconds: 60,
        async handler() {
          await new Promise((r) => setTimeout(r, 200));
          finished = true;
        },
      },
    };
    const worker = createWorker({
      db: h.db,
      ports: h.ports.ports,
      clock: h.clock,
      defaults: { require_sign_in_for_decisions: false, mcp_tier4_enabled: true },
      kinds,
      id: "slow",
      pollMs: 50,
    });
    await add("test-slow");
    worker.start();
    await new Promise((r) => setTimeout(r, 60));
    await worker.stop();
    expect(finished).toBe(true);

    h.clock.advance(8 * 24 * 3_600_000);
    const before = await withSession(h.db, workerSession, (tx) =>
      tx.execute(
        sql`SELECT count(*)::int AS n FROM jobs WHERE completed_at IS NOT NULL AND last_error IS NULL AND completed_at < ${h.clock.now()}::timestamptz - interval '7 days'`,
      ),
    );
    const report = await worker.maintenance();
    expect(report?.deleted).toBe((before.rows[0] as { n: number }).n);
    const kept = await h.sql("admin", (tx) =>
      tx.execute(
        sql`SELECT count(*)::int AS n FROM jobs WHERE completed_at IS NOT NULL AND last_error IS NOT NULL`,
      ),
    );
    expect((kept.rows[0] as { n: number }).n).toBeGreaterThan(0);
    expect(report?.keys).toBeGreaterThanOrEqual(0);
  });

  it("fires a deadline once while the requirement is still open, and not after it closed", async () => {
    await h.run("enable-template", "admin", {
      project_id: h.organization.projectId,
      template: "purchase-request",
    });
    await h.grantRole("requester", "Requester");
    await h.grantRole("reviewer", "Finance");
    const started = await h.run<{ case: { id: string } }>("start-case", "requester", {
      project_id: h.organization.projectId,
      process_id: (
        await h.run<{ items: { id: string }[] }>("list-processes", "admin", {
          project_id: h.organization.projectId,
        })
      ).items[0]?.id,
      intake_values: { amount: { amount: "10", currency: "USD" }, vendor: "Pens", reason: "Pens" },
    });
    const quote = await h.seedDocument({
      name: "Q",
      typeSlug: "quote",
      projectId: h.organization.projectId,
    });
    const justification = await h.seedDocument({
      name: "J",
      typeSlug: "justification",
      projectId: h.organization.projectId,
    });
    for (const v of [quote.versionIds[0], justification.versionIds[0]]) {
      await h.run("add-evidence", "requester", {
        project_id: h.organization.projectId,
        case_id: started.case.id,
        kind: "document",
        document_version_id: v,
        requirement_id: "documents",
      });
    }
    await h.run("decide", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      requirement_id: "documents",
      outcome: "Submit",
    });
    // Nothing fires before the deadline.
    await h.worker.runOnce();
    const none = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT id FROM events WHERE type = 'assignment.overdue'`),
    );
    expect(none.rowCount).toBe(0);
    h.clock.advance(73 * 3_600_000);
    // Drain: earlier tests left due jobs of other kinds behind.
    let ran = 0;
    for (let i = 0; i < 10; i++) {
      const n = await h.worker.runOnce();
      ran += n;
      if (n === 0) break;
    }
    expect(ran).toBeGreaterThanOrEqual(1);
    const overdue = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT payload FROM events WHERE type = 'assignment.overdue'`),
    );
    expect(overdue.rowCount).toBe(1);
    expect(
      (overdue.rows[0] as { payload: { requirement_id: string } }).payload.requirement_id,
    ).toBe("budget");
    const listed = await h.run<{ items: { summary: { overdue: boolean } }[] }>(
      "list-cases",
      "reviewer",
      { project_id: h.organization.projectId, overdue: true },
    );
    expect(listed.items.some((c) => c.summary.overdue)).toBe(true);
    const mine = await h.run<{ items: { requirement_id: string }[] }>(
      "list-assignments",
      "reviewer",
      { mine: true, overdue: true },
    );
    expect(mine.items.map((a) => a.requirement_id)).toContain("budget");
  });
});
