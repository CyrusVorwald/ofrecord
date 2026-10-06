import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { systemActorOf } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import { rows, withSession } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { jobById } from "../testing/jobs.ts";
import { defineJobKind } from "./define.ts";
import { enqueue } from "./queue.ts";
import { recordFailureOnce, recordJobFailureKey } from "./record-failure.ts";
import { createWorker, type JobKind } from "./worker.ts";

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
  const workerFor = (id: string, kinds: Record<string, JobKind>) =>
    createWorker({
      ...h.deps,
      kinds,
      id,
    });
  const key = (name: string) => `${h.organization.organizationId}/${name}`;

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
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
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'after_commit_failed' AND subject_id = ${id}`,
      ),
    );
    expect(audits.map((a) => a.detail)).toEqual([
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
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'rollback_failed' AND subject_id = ${id}`,
      ),
    );
    expect(audits.map((a) => a.detail)).toEqual([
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
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${id}`,
      ),
    );
    expect(audits.map((a) => a.detail)).toEqual([
      {
        kind: "test-on-failed-throws",
        attempts: 1,
        error: "always",
        on_failed_error: expect.any(String),
      },
    ]);
    const notices = await h.sql("admin", (tx) =>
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
    const audits = await h.sql("admin", (tx) =>
      rows<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${id}`,
      ),
    );
    expect(audits.map((a) => a.detail)).toEqual([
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
    let entered: () => void = () => {};
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onFailed = async () => {
      onFailedRuns++;
      entered();
      await released;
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
    await inside;
    const second = record();
    // The second waits on the job's row while the first is inside onFailed.
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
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
});
