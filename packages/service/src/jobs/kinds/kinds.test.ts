import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUDIT_PACKAGE_JOB } from "../../audit-package/job.ts";
import { PROCESS_VERSION_JOB } from "../../documents/index.ts";
import { SOURCE_CHECK_JOB } from "../../documents/source-check.ts";
import { SEND_NOTIFICATION_JOB } from "../../notifications/index.ts";
import { createHarness, type Harness, hasDatabase } from "../../testing/harness.ts";
import { RECORD_JOB_FAILURE_JOB } from "../record-failure.ts";
import { createWorker } from "../worker.ts";
import { jobKinds } from "./index.ts";

const src = join(import.meta.dirname, "../..");

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });

/** The constants a `kind:` in an `enqueue` call may name instead of a string. */
const constants: Record<string, string> = {
  PROCESS_VERSION_JOB,
  SEND_NOTIFICATION_JOB,
  RECORD_JOB_FAILURE_JOB,
  SOURCE_CHECK_JOB,
  AUDIT_PACKAGE_JOB,
};

describe("job kinds", () => {
  it("say what they were for, so a failure is raised, except sending a notice and recording a failure", () => {
    const quiet = [SEND_NOTIFICATION_JOB, RECORD_JOB_FAILURE_JOB];
    for (const [name, kind] of Object.entries(jobKinds)) {
      expect(typeof kind.failure === "function", name).toBe(!quiet.includes(name));
    }
  });

  it("include every kind the service enqueues", () => {
    const enqueued = new Set<string>();
    for (const file of sources(src)) {
      const text = readFileSync(file, "utf8");
      // A call to the job queue's `enqueue`, not a stream controller's or the definition itself.
      for (const call of text.matchAll(/(?<![.\w]|function )enqueue\(([\s\S]*?)\);/g)) {
        const kind = /kind:\s*([^,\s}]+)/.exec(call[1] ?? "");
        expect(kind, `${file}: an enqueue without a kind`).not.toBeNull();
        const value = kind?.[1] ?? "";
        const literal = /^"([^"]+)"$/.exec(value)?.[1];
        const constant = /^[A-Z][A-Z0-9_]*$/.test(value) ? constants[value] : undefined;
        const name = literal ?? constant;
        // A kind that is neither a string nor a known constant would otherwise go unchecked.
        expect(name, `${file}: kind: ${value}`).toBeDefined();
        enqueued.add(name as string);
      }
    }
    expect(enqueued.size).toBeGreaterThanOrEqual(5);
    expect(enqueued).toContain(SOURCE_CHECK_JOB);
    expect(enqueued).toContain(AUDIT_PACKAGE_JOB);
    expect([...enqueued].filter((k) => !(k in jobKinds))).toEqual([]);
  });

  it("register the source check and fail a Version that could not be processed", () => {
    expect(jobKinds[SOURCE_CHECK_JOB]?.failure).toBeTypeOf("function");
    expect(jobKinds[PROCESS_VERSION_JOB]?.onFailed).toBeTypeOf("function");
  });
});

describe.skipIf(!hasDatabase())("a job that runs out of attempts", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("records the failure on its own subject before it is raised, once", async () => {
    const order: string[] = [];
    const worker = createWorker({
      db: h.db,
      ports: h.ports.ports,
      clock: h.clock,
      defaults: { require_sign_in_for_decisions: false, mcp_tier4_enabled: true },
      publicUrl: h.publicUrl,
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
    for (let i = 0; i < 5 && (await worker.runOnce()) > 0; i++) {}
    expect(order).toEqual(["onFailed:test-on-failed:always fails", "failure"]);
  });
});
