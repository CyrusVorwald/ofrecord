import { type AnswerBody, type ModelDescription, PortError } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { Check } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { yesNoCheck } from "../testing/checks.ts";
import { ask, askAgain } from "./run.ts";
import type { Planned } from "./sources.ts";

/** One Check over one field, asked of a model that answers it `body` and the probe `probe`. */
async function asked(
  answer: Check["answer"],
  body: AnswerBody | (() => AnswerBody) | null,
  {
    probe = 0.02,
    describe = {},
    threshold = 0.8,
  }: { probe?: number; describe?: Partial<ModelDescription>; threshold?: number } = {},
) {
  const check = yesNoCheck("judged", [{ field: "reason" }], { answer, threshold });
  const model = scriptedModel({
    answers: {
      ...(body ? { judged: body } : {}),
      "steering-probe": yes(probe),
    },
    describe,
  });
  const planned: Planned = {
    check,
    attachedTo: "form",
    moment: "filling",
    projectId: "project",
    processId: "process",
    processVersionId: "version",
    caseId: null,
    caseRequirementId: null,
    requirementId: null,
    inputs: [
      {
        read: { field: "reason" },
        source: "form_field",
        label: "Reason",
        ref: {},
        sha256: "0".repeat(64),
        length: 4,
        cut: false,
        sent: false,
      },
    ],
    parts: [{ input: 0, source: "form_field", label: "Reason", text: "Text" }],
    unavailable: null,
    expected: null,
    inputHash: "0".repeat(64),
  };
  const asking = {
    model,
    description: model.describe(),
    ceiling: "decide" as const,
    timeoutMs: 1000,
    sampleRate: () => 0,
  };
  const { run, refusal } = await ask(planned, asking);
  return { ...run, refusal, sent: model.calls[0]?.questions.map((q) => q.id) };
}

function yes(p: number, confidence: number | null = Math.max(p, 1 - p)): AnswerBody {
  return { type: "yes_no", yes: p, confidence };
}

describe("a run the model did not answer", () => {
  it("answers the port's refusal beside the run, so a job reads the wait it named", async () => {
    const said = new PortError("rate_limited", "The model answered 429.", {
      status: 429,
      retryAfterMs: 60_000,
    });
    const run = await asked({ type: "yes_no", expect: "yes" }, () => {
      throw said;
    });
    expect(run.unavailable_reason).toBe("model_error");
    expect(run.refusal).toBe(said);
  });

  it("stores a revoked key or a request the provider refuses as a configuration error, which a later request asks again (ports C-2, review M1)", async () => {
    for (const code of ["access_revoked", "invalid_request"] as const) {
      const run = await asked({ type: "yes_no", expect: "yes" }, () => {
        throw new PortError(code, "The provider refused.");
      });
      expect(run.unavailable_reason).toBe("configuration_error");
      // Fixing the key must clear it, so a stored one is never reused; the job still does not
      // retry it, since its refusal is final (upload-job.test.ts, service C-1).
      expect(askAgain(run.unavailable_reason)).toBe(true);
    }
  });
});

describe("an answer mapped to a result", () => {
  it("reads yes at exactly 0.5, against the answer expected", async () => {
    const at = { threshold: 0.5 };
    expect((await asked({ type: "yes_no" }, yes(0.5), at)).result).toBe("clear");
    expect((await asked({ type: "yes_no" }, yes(0.49), at)).result).toBe("concern");
    expect((await asked({ type: "yes_no", expect: "no" }, yes(0.2), at)).result).toBe("clear");
    expect((await asked({ type: "yes_no", expect: "no" }, yes(0.5), at)).result).toBe("concern");
  });

  it("takes the most probable choice, the first declared on a tie", async () => {
    const choices = [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ];
    const tie: AnswerBody = {
      type: "choice",
      choices: [
        { id: "b", probability: 0.5 },
        { id: "a", probability: 0.5 },
      ],
      confidence: 0.5,
    };
    const at = { threshold: 0.5 };
    const a = await asked({ type: "choice", choices, expect: ["a"] }, tie, at);
    expect(a.result).toBe("clear");
    const b = await asked({ type: "choice", choices, expect: ["b"] }, tie, at);
    expect(b.result).toBe("concern");
  });

  it("holds a score at its least expected value clear", async () => {
    const score = { type: "score", min: 0, max: 5, expectAtLeast: 3 } as const;
    const at = (n: number): AnswerBody => ({ type: "score", score: n, confidence: 0.9 });
    expect((await asked(score, at(3))).result).toBe("clear");
    expect((await asked(score, at(2.9))).result).toBe("concern");
  });

  it("is not sure below the threshold or with no confidence from a model that reports one", async () => {
    expect((await asked({ type: "yes_no" }, yes(0.79))).result).toBe("unsure");
    expect((await asked({ type: "yes_no" }, yes(0.8))).result).toBe("clear");
    expect((await asked({ type: "yes_no" }, yes(0.9, null))).result).toBe("unsure");
  });

  it("reads a model that reports no confidence as it answers", async () => {
    const describe = { reportsConfidence: false };
    expect((await asked({ type: "yes_no" }, yes(0.9, null), { describe })).result).toBe("clear");
    expect((await asked({ type: "yes_no" }, yes(0.1, null), { describe })).result).toBe("concern");
  });

  it("stores an answer the model could not give as could not run", async () => {
    expect(await asked({ type: "yes_no" }, { type: "unsupported" })).toMatchObject({
      result: "unavailable",
      unavailable_reason: "unsupported",
    });
  });

  it("suspects steering from a probe yes at exactly the threshold, whatever the answer", async () => {
    expect(await asked({ type: "yes_no" }, yes(0.9), { probe: 0.8 })).toMatchObject({
      result: "concern",
      steering_suspected: true,
    });
    expect(await asked({ type: "yes_no" }, yes(0.9), { probe: 0.79 })).toMatchObject({
      result: "clear",
      steering_suspected: false,
    });
  });

  it("suspects steering at the probe's own evaluated cut, whatever the Check's threshold (service C-3)", async () => {
    const strict = await asked({ type: "yes_no" }, yes(0.99), { probe: 0.85, threshold: 0.95 });
    expect(strict).toMatchObject({ result: "concern", steering_suspected: true });
    const loose = await asked({ type: "yes_no" }, yes(0.9), { probe: 0.7, threshold: 0.6 });
    expect(loose).toMatchObject({ result: "clear", steering_suspected: false });
  });

  it("asks no probe of an adapter without yes or no, and suspects nothing", async () => {
    const score = { type: "score", min: 0, max: 5, expectAtLeast: 3 } as const;
    const run = await asked(
      score,
      { type: "score", score: 4, confidence: 0.9 },
      {
        probe: 0.99,
        describe: { answerTypes: ["score"] },
      },
    );
    expect(run).toMatchObject({ result: "clear", steering_suspected: false, sent: ["judged"] });
    expect(run.questions.map((q) => q.id)).toEqual(["judged"]);
  });
});
