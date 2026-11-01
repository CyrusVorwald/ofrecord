import { readdirSync } from "node:fs";
import { join } from "node:path";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AUDIT_PACKAGE_JOB } from "../../audit-package/job.ts";
import { SOURCE_CHECK_JOB } from "../../documents/source-check.ts";
import { RAISED_REQUIREMENT_PREFIX } from "../../notifications/index.ts";
import { rows } from "../../session/index.ts";
import { lockTx } from "../../sql.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../../testing/harness.ts";
import { defineJobKind } from "../define.ts";
import { RECORD_JOB_FAILURE_JOB } from "../record-failure.ts";
import { createWorker } from "../worker.ts";
import { deadline } from "./deadline.ts";
import { jobKinds, kindsByName } from "./index.ts";
import { reminder } from "./reminder.ts";

/** The names of the kinds the service's sources declare: each `defineJobKind` result they export. */
async function declaredKinds(): Promise<Set<string>> {
  const src = join(import.meta.dirname, "../..");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("testing"),
  );
  const declared = new Set<string>();
  for (const file of files) {
    const exports: Record<string, { name?: string; enqueue?: unknown } | null> = await import(
      join(src, file)
    );
    for (const value of Object.values(exports)) {
      if (value?.enqueue && value.name) declared.add(value.name);
    }
  }
  return declared;
}

describe("job kinds", () => {
  it("say what they were for, or why a failure of theirs is only audited", () => {
    const spec = {
      name: "a-kind",
      payload: z.object({}),
      maxAttempts: 1,
      leaseSeconds: 1,
      handler: async () => {},
    };
    // @ts-expect-error A kind that leaves out what its failure raises does not compile.
    defineJobKind(spec);
    // @ts-expect-error Nor one whose failure is only audited without saying why.
    defineJobKind({ ...spec, failure: null });
    // @ts-expect-error Nor is a kind registered that was not declared through defineJobKind.
    kindsByName([{ name: "a-kind", maxAttempts: 1, leaseSeconds: 1, handler: async () => {} }]);
    // Said, it raises nothing: the worker only audits it.
    expect(defineJobKind({ ...spec, failure: null, quiet: "A test's kind." }).failure).toBe(
      undefined,
    );
  });

  it("refuse a kind name given twice, as the registry refuses an operation's", () => {
    expect(() => kindsByName([deadline, reminder, deadline])).toThrow(
      "Job kind deadline is registered twice.",
    );
  });

  it("register every kind the service declares, and recording a failure only in the worker", async () => {
    const declared = await declaredKinds();
    expect(declared.size).toBeGreaterThanOrEqual(8);
    expect(declared).toContain(SOURCE_CHECK_JOB);
    expect(declared).toContain(AUDIT_PACKAGE_JOB);
    // Every worker knows recording a failure without being told, so the list leaves it out.
    expect(RECORD_JOB_FAILURE_JOB in jobKinds).toBe(false);
    expect([...declared].filter((k) => !(k in jobKinds) && k !== RECORD_JOB_FAILURE_JOB)).toEqual(
      [],
    );
  });
});

describe.skipIf(!hasDatabase())("a job that runs out of attempts", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("records the failure on its own subject before it is raised, once", async () => {
    const order: string[] = [];
    const worker = createWorker({
      ...h.deps,
      id: `on-failed-${h.slug}`,
      kinds: {
        "test-on-failed": {
          maxAttempts: 1,
          leaseSeconds: 60,
          async handler() {
            throw new Error("always fails");
          },
          async onFailed(_ctx, job, error) {
            order.push(`onFailed:${job.kind}:${error}`);
          },
          async failure() {
            order.push("failure");
            return null;
          },
        },
      },
    });
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${h.organization.organizationId}, 'test-on-failed', '{}'::jsonb, ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    await h.drain(worker);
    expect(order).toEqual(["onFailed:test-on-failed:always fails", "failure"]);
  });

  it("raises a failure on its case while a command holds the case and waits for the events lock, without a deadlock", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Locks" })).case.id;
    const worker = createWorker({
      ...h.deps,
      id: `deadlock-${h.slug}`,
      kinds: {
        "test-raises": {
          maxAttempts: 1,
          leaseSeconds: 60,
          async handler() {
            throw new Error("always fails");
          },
          // Its subject records the failure with an event, as a Version that failed does.
          async onFailed(ctx, job) {
            ctx.emit([
              { type: "document_version.failed", subjectId: job.id, projectId: null, payload: {} },
            ]);
          },
          async failure() {
            return { title: "Locks failed", what: "test the locks", caseId };
          },
        },
      },
    });
    const jobId = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id)
            VALUES (${jobId}, ${h.organization.organizationId}, 'test-raises', '{}'::jsonb, ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    expect(await worker.runOnce()).toBe(1);
    // A command's transaction: it holds the Case, and its events wait for the follow-up's.
    let followUp: Promise<number> = Promise.resolve(0);
    await h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM cases WHERE id = ${caseId} FOR UPDATE`);
      followUp = worker.runOnce();
      await untilWaiting(h, sql`wait_event_type = 'Lock'`);
      await lockTx(tx, "events", h.organization.organizationId);
    });
    expect(await followUp).toBe(1);
    const raised = await h.sql("admin", (tx) =>
      rows<{ requirement_id: string }>(
        tx,
        sql`SELECT requirement_id FROM case_requirements WHERE case_id = ${caseId}
             AND requirement_id = ${`${RAISED_REQUIREMENT_PREFIX}${jobId}`}`,
      ),
    );
    expect(raised).toHaveLength(1);
    // Read as the System, which wrote it: its subject is no Version anyone else can open.
    const recorded = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM events WHERE subject_id = ${jobId} AND type = 'document_version.failed'`,
      ),
    );
    expect(recorded).toHaveLength(1);
  });
});
