import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { run } from "./commands/run.ts";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { evaluate } from "./evaluate/index.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";
import { actors, at, caseWith, decision } from "./fixtures/state.ts";
import { desiredAssignments, fallbackAsked } from "./index.ts";
import type { CaseState } from "./state.ts";
import { verify } from "./verify.ts";

/**
 * A fallback approver (docs/process-definition.md, Separation of duties): when separation of duties
 * leaves fewer able to decide a Requirement than it needs, the people its fallback names are asked,
 * as Ramp routes a step whose submitter was its only approver to a fallback.
 */
const fallsBack = withRequirement("approval", { fallback: { role: "Finance" } });
const now = at(10);

/** Ana submitted the case and is the only Approver; Sam holds Finance. */
const onlySubmitter = (patch: Partial<CaseState> = {}): CaseState =>
  caseWith({
    definition: fallsBack,
    submitterId: "ana",
    eligibility: { ...caseWith().eligibility, approval: ["ana"] },
    fallbackEligibility: { approval: ["sam", "ana"] },
    decisions: [
      decision(2, "documents", "ana"),
      decision(3, "budget", "sam"),
      decision(4, "legal", "lee"),
    ],
    lastSequence: 4,
    ...patch,
  });

const approval = (s: CaseState, reader?: string) =>
  evaluate(s, now, undefined, reader).requirements.find((r) => r.id === "approval");

describe("fallback approver", () => {
  it("asks the fallback when the submitter was the only one who may decide, and lets them decide", () => {
    const s = onlySubmitter();
    const r = approval(s);
    // Ana stays barred however the fallback names her; Sam, whom it adds, may decide.
    expect(r?.eligible).toEqual(["sam"]);
    expect(r?.waitingOn).toEqual(["sam"]);
    expect(r?.explanation).toBe("Waiting on Sam Lee.");
    expect(approval(s, "sam")?.whyYouMayAct).toBe(
      "You are asked because separation of duties leaves no one else to decide this.",
    );
    expect(desiredAssignments(s, now).filter((a) => a.requirementId === "approval")).toEqual([
      expect.objectContaining({ assigneeRole: "Approver", assigneeActorId: null }),
      expect.objectContaining({
        assigneeRole: "Finance",
        assigneeActorId: null,
        barredActorIds: ["ana"],
        via: "fallback",
      }),
    ]);
    const decided = run(
      s,
      { command: "decide", requirementId: "approval", decisionId: "d-sam", outcome: "Approve" },
      actors.sam,
      now,
    );
    expect(decided.ok).toBe(true);
    const refused = run(
      s,
      { command: "decide", requirementId: "approval", decisionId: "d-ana", outcome: "Approve" },
      actors.ana,
      now,
    );
    expect(refused.ok ? null : refused.refusal.code).toBe("separation-of-duties");
  });

  it("asks no fallback while someone else may decide, or when no one was barred", () => {
    // Kim, another Approver, is left once Ana is barred: the policy suffices.
    const withKim = onlySubmitter({
      eligibility: { ...caseWith().eligibility, approval: ["ana", "kim"] },
    });
    expect(approval(withKim)?.waitingOn).toEqual(["kim"]);
    expect(desiredAssignments(withKim, now).some((a) => a.via === "fallback")).toBe(false);
    // No one holds the Role at all: that is no separation of duties, so the fallback stays out.
    const empty = onlySubmitter({ eligibility: { ...caseWith().eligibility, approval: [] } });
    expect(approval(empty)?.waitingOn).toEqual([]);
    expect(desiredAssignments(empty, now).some((a) => a.via === "fallback")).toBe(false);
  });

  it("asks no fallback the Process does not name", () => {
    const s = onlySubmitter({ definition: purchaseRequest });
    expect(approval(s)?.waitingOn).toEqual([]);
    expect(approval(s)?.explanation).toBe("No one is currently able to act on this.");
  });

  it("says the fallback in the definition's sentence and in what changed", () => {
    expect(definitionSentences(fallsBack, references).requirements.approval).toContain(
      "asking anyone with the Finance role when separation of duties leaves no one to decide it",
    );
    expect(definitionChanges(purchaseRequest, fallsBack, references)).toContain(
      "Approval is now asking anyone with the Finance role when separation of duties leaves no one to decide it.",
    );
    expect(definitionChanges(fallsBack, purchaseRequest, references)).toContain(
      "Approval no longer names a fallback.",
    );
  });
});

describe("fallback verification", () => {
  const messages = (patch: Parameters<typeof withRequirement>[1]) =>
    verify(withRequirement("approval", patch), references)
      .findings.filter((f) => f.requirementIds?.includes("approval"))
      .map((f) => [f.level, f.code, f.message]);

  it("accepts a fallback to people who exist", () => {
    expect(messages({ fallback: { role: "Finance" } }).map(([, code]) => code)).not.toContain(
      "fallback-to-same",
    );
  });

  it("fallback-under-all", () => {
    expect(messages({ fallback: { role: "Finance" }, satisfiedBy: { all: true } })).toContainEqual([
      "blocking",
      "fallback-under-all",
      "Approval names a fallback, but asks everyone it names, so no one the fallback adds can decide it.",
    ]);
  });

  it("fallback-to-same", () => {
    expect(messages({ fallback: { role: "Approver" } })).toContainEqual([
      "warning",
      "fallback-to-same",
      "Approval falls back to the people it already asks.",
    ]);
  });

  it("fallback-without-separation", () => {
    expect(
      messages({
        fallback: { role: "Finance" },
        distinctFrom: undefined,
        distinctFromSubmitter: false,
      }),
    ).toContainEqual([
      "warning",
      "fallback-without-separation",
      "Approval names a fallback, but no rule of separation of duties can leave it without someone to decide it, so the fallback is never asked.",
    ]);
  });

  it("fallback-without-separation where the only rule names itself or no Requirement", () => {
    for (const distinctFrom of [["approval"], ["nowhere"]])
      expect(
        messages({ fallback: { role: "Finance" }, distinctFrom, distinctFromSubmitter: false }).map(
          ([, code]) => code,
        ),
      ).toContain("fallback-without-separation");
  });

  it("refuses a fallback to no one or to a role that does not exist", () => {
    expect(messages({ fallback: { members: [] } })).toContainEqual([
      "blocking",
      "unsatisfiable",
      expect.stringContaining("its fallback asks no one"),
    ]);
    expect(messages({ fallback: { role: "Nobody" } })).toContainEqual([
      "blocking",
      "unknown-reference",
      "Approval refers to Nobody, which does not exist.",
    ]);
  });
});

describe("the fallbacks a setup asks for", () => {
  /** What verification warns of, with references that carry no membership to count. */
  const warned = (definition: ProcessDefinition) =>
    verify(definition, references)
      .findings.filter((f) => f.code === "fallback-missing")
      .flatMap((f) => f.requirementIds ?? []);

  it("are the reviews and approvals kept apart from someone that name no fallback", () => {
    expect(fallbackAsked(purchaseRequest)).toEqual(["budget", "legal", "approval"]);
    expect(fallbackAsked(fallsBack)).toEqual(["budget", "legal"]);
  });

  it("leave out a submission kept apart, and a rule naming only itself or no Requirement", () => {
    const apart = withRequirement("documents", { distinctFromSubmitter: true });
    expect(fallbackAsked(apart)).toEqual(["budget", "legal", "approval"]);
    const nameless = withRequirement("budget", {
      distinctFromSubmitter: false,
      distinctFrom: ["budget", "nowhere"],
    });
    expect(fallbackAsked(nameless)).toEqual(["legal", "approval"]);
  });

  it("are what verification warns of while no membership was read", () => {
    for (const definition of [purchaseRequest, fallsBack])
      expect(warned(definition)).toEqual(fallbackAsked(definition));
  });
});
