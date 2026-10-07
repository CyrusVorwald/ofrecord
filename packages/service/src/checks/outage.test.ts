import { randomUUID } from "node:crypto";
import type { ModelPort } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CheckRunView } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase, type StartedCase } from "../testing/harness.ts";

/** A model that is away never blocks a case: each run is stored as could not run (A15, run half). */
describe.skipIf(!hasDatabase())("checks when the model is away", () => {
  let h: Harness;
  let draft: () => Promise<{ items: CheckRunView[] }>;
  beforeAll(async () => {
    h = await createHarness({ defaults: { checks_timeout_ms: 150 } });
    const { projectId, processId } = await purchaseWithChecks(h, {
      form: [
        yesNoCheck("advised", [{ field: "reason" }]),
        yesNoCheck("held", [{ field: "vendor" }], { setting: "require" }),
      ],
    });
    draft = () =>
      h.run("run-checks", "requester", {
        project_id: projectId,
        process_id: processId,
        form: "purchase-request",
        values: { vendor: "Acme", reason: `Reason ${randomUUID()}` },
      });
  });
  afterAll(async () => {
    await h.close();
  });

  const silent: ModelPort = {
    describe: scriptedModel().describe,
    answer: () => new Promise(() => {}),
  };

  it.each([
    ["never answers", silent],
    ["answers too late", scriptedModel({ stall: true })],
  ])("stores a time-out within the limit when the model %s", async (_, model) => {
    h.useModel(model);
    const started = performance.now();
    const { items } = await draft();
    expect(performance.now() - started).toBeLessThan(3000);
    for (const run of items) {
      expect(run).toMatchObject({
        result: "unavailable",
        unavailable_reason: "timeout",
        answers: null,
      });
      expect(run.latency_ms).toBeGreaterThanOrEqual(150);
    }
  });

  it("stores a model error once, with no retry, and tells the requester by the setting", async () => {
    const failing = scriptedModel({ fail: "provider_error" });
    h.useModel(failing);
    const { items } = await draft();
    expect(failing.calls).toHaveLength(2);
    expect(
      items.map((r) => [r.unavailable_reason, r.requester_sentence, r.reviewer_sentences]),
    ).toEqual([
      [
        "model_error",
        "A check could not run. You can still submit.",
        ["The check Check advised could not run when this was submitted."],
      ],
      [
        "model_error",
        "A check could not run. Give a reason to submit without it.",
        ["The check Check held could not run when this was submitted."],
      ],
    ]);
    expect((await h.startPurchase<StartedCase>({ amount: "100" })).case.final_state).toBeNull();
  });
});
