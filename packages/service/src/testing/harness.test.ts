import { existsSync, readFileSync } from "node:fs";
import { templateUrl, testRun } from "@ofrecord/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Worker } from "../jobs/worker.ts";
import { coverageFileFor } from "./coverage.ts";
import { createHarness, type Harness, hasDatabase } from "./harness.ts";

/** The harness's own promises: what `drain` and the coverage gate rest on. */
describe.skipIf(!hasDatabase())("the test harness", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(async () => {
    await h?.close();
  });

  it("fails a drain whose jobs are still due after twenty rounds, rather than stop quietly", async () => {
    const endless = { runOnce: async () => 1 } as unknown as Worker;
    await expect(h.drain(endless)).rejects.toThrow(
      "Jobs were still due after twenty rounds of the worker.",
    );
  });

  it("ends a drain whose fan-out is exactly twenty rounds deep", async () => {
    let left = 20;
    const twenty = { runOnce: async () => (left-- > 0 ? 1 : 0) } as unknown as Worker;
    await expect(h.drain(twenty)).resolves.toBe(20);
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
