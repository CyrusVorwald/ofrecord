import { randomUUID } from "node:crypto";
import { requesterSentence, reviewerSentences, type StoredRun } from "@ofrecord/engine";
import type { ModelPort } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CheckRunView } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type StartedCase,
} from "../testing/harness.ts";

/** A model that is away never blocks a case: each run is stored as could not run (A15, run half). */
describe.skipIf(!hasDatabase())("checks when the model is away", () => {
  let h: Harness;
  let draft: () => Promise<{ items: CheckRunView[] }>;
  let start: (extra?: Record<string, unknown>) => Promise<StartedCase>;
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
    start = (extra = {}) =>
      h.run("start-case", "requester", {
        project_id: projectId,
        process_id: processId,
        intake_values: {
          amount: { amount: "100", currency: "USD" },
          item: "Acme",
          vendor: "Acme",
          reason: "Why",
        },
        ...extra,
      });
  });
  afterAll(async () => {
    await h?.close();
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
    // The limit itself is run.test.ts's, with a fake clock; here the time-out is recorded.
    const { items } = await draft();
    for (const run of items) {
      expect(run).toMatchObject({
        result: "unavailable",
        unavailable_reason: "timeout",
        answers: null,
      });
      expect(run.latency_ms).toBe(150);
    }
  });

  it("stores a model error once, with no retry, and tells the requester by the setting", async () => {
    const failing = scriptedModel({ fail: "provider_error" });
    h.useModel(failing);
    const { items } = await draft();
    expect(failing.calls).toHaveLength(2);
    /** Each run as the engine reads it, from literal facts. */
    const away = (name: string, settingInForce: StoredRun["settingInForce"]): StoredRun => ({
      name,
      settingInForce,
      result: "unavailable",
      unavailableReason: "model_error",
      confidence: null,
      steering: false,
      cut: false,
    });
    const advised = away("Check advised", "advise");
    const heldRun = away("Check held", "require");
    expect(
      items.map((r) => [r.unavailable_reason, r.requester_sentence, r.reviewer_sentences]),
    ).toEqual([
      ["model_error", requesterSentence(advised), reviewerSentences(advised)],
      ["model_error", requesterSentence(heldRun), reviewerSentences(heldRun)],
    ]);
    // The start is held until a person gives a reason to submit without the check (A15).
    const held = await failure(start());
    const checks = held.details.checks as { check_run_id: string; sentence: string }[];
    expect(checks.map((c) => c.sentence)).toEqual([requesterSentence(heldRun)]);
    const reason = { check_run_id: checks[0]?.check_run_id, reason_kind: "fix_later" };
    expect((await start({ check_overrides: [reason] })).case.final_state).toBeNull();
  });
});
