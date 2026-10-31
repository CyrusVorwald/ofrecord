import { existsSync, readFileSync } from "node:fs";
import { templateUrl, testRun } from "@ofrecord/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Worker } from "../jobs/worker.ts";
import { coverageFileFor } from "./coverage.ts";
import { createHarness, DRAIN_PASSES, type Harness, hasDatabase } from "./harness.ts";

/** The harness's own promises: what `drain` and the coverage gate rest on. */
describe.skipIf(!hasDatabase())("the test harness", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(async () => {
    await h?.close();
  });

  it("fails a drain whose jobs are still due after its passes, naming them, rather than stop quietly", async () => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id) VALUES (gen_random_uuid(), ${h.organization.organizationId}, 'kind-no-worker-runs', '{}', ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    const endless = { runOnce: async () => 1 } as unknown as Worker;
    // Other kinds the shared database has due may be named beside it.
    await expect(h.drain(endless)).rejects.toThrow(
      new RegExp(
        `^Jobs were still due after ${DRAIN_PASSES} passes of the worker: .*kind-no-worker-runs \\(1\\)`,
      ),
    );
  });

  it("ends a drain whose fan-out is exactly as deep as its passes", async () => {
    let left = DRAIN_PASSES;
    const deep = { runOnce: async () => (left-- > 0 ? 1 : 0) } as unknown as Worker;
    await expect(h.drain(deep)).resolves.toBe(DRAIN_PASSES);
  });

  it("does not count its own setup toward the coverage gate, only a test's calls", async () => {
    // Every line the run recorded, repeats included: the gate's set would hide a second grant.
    const file = coverageFileFor(templateUrl(), testRun());
    const granted = () =>
      existsSync(file)
        ? readFileSync(file, "utf8")
            .split("\n")
            .filter((l) => l.startsWith("grant-role:")).length
        : 0;
    const before = granted();
    await h.grantRole("reviewer", "Requester");
    expect(granted()).toBe(before);
  });
});
