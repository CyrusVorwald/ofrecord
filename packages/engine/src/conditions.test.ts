import type { ConditionSpec, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { run } from "./commands/run.ts";
import { consequence } from "./difference.ts";
import { asks, evaluate } from "./evaluate/index.ts";
import {
  names,
  purchaseRequest,
  references,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  decide,
  decision,
  document,
  okAt,
  refusedAt,
} from "./fixtures/state.ts";
import { definitionNames, expectWritten, name, sampleNames } from "./fixtures/writing.ts";
import { type HistorySentenceEntry, historySentence } from "./history-sentence.ts";
import { conditionRequirementsOf } from "./index.ts";
import type { Actor, CaseState } from "./state.ts";
import { verify, verifyRequirement } from "./verify.ts";

/**
 * Conditions (docs/process-definition.md, Conditions; docs/case-model.md, Evaluation): Legal review
 * approves with a condition Sam Lee provides and Lee Park verifies. Their sentences are in
 * writing.test.ts.
 */
const hint = "Name what the vendor must send before the order goes out.";
const condition = (blocks: ConditionSpec["blocks"] = { milestone: "approved" }): ConditionSpec => ({
  text: hint,
  owner: { role: "Requester" },
  verifier: { role: "Legal" },
  blocks,
});
const outcomes = (
  c: ConditionSpec | undefined = condition(),
): NonNullable<Requirement["outcomes"]> => [
  { name: "Approve", effect: "satisfies" },
  {
    name: "Approve with conditions",
    effect: "satisfies_with_condition",
    ...(c ? { condition: c } : {}),
  },
  { name: "Return", effect: "returns", returns: ["documents"] },
  { name: "Veto", effect: "vetoes" },
];
const conditional = (c?: ConditionSpec, patch: Partial<Requirement> = {}): ProcessDefinition =>
  withRequirement("legal", { outcomes: outcomes(c), ...patch });

const quote = document(2, "documents", "doc-quote", "v1", { documentTypeSlug: "quote" });
const justification = document(3, "documents", "doc-just", "v1", {
  documentTypeSlug: "justification",
});
const provide = "legal-condition-1-provide";
const verifyId = "legal-condition-1-verify";
/** Legal review open to Ana Ruiz, with the documents submitted and the budget approved. */
const ready = (definition = conditional(), verifiers = ["lee"]): CaseState =>
  caseWith({
    definition,
    evidence: [quote, justification],
    decisions: [
      decision(4, "documents", "ana", { outcome: "Submit" }),
      decision(5, "budget", "sam"),
    ],
    eligibility: {
      ...caseWith().eligibility,
      legal: ["ana", "lee"],
      [provide]: ["sam"],
      [verifyId]: verifiers,
      "legal-condition-2-provide": ["sam"],
      "legal-condition-2-verify": ["lee"],
    },
    lastSequence: 5,
  });

const withCondition = decide("legal", "Approve with conditions", {
  conditionText: "Provide the insurance certificate",
});
const close = { command: "close-case", reason: "No longer needed." } as const;
const ok = okAt(at(10));
const refused = refusedAt(at(10));
type Ran = ReturnType<typeof ok>;
const status = (r: Ran, id: string) => r.after.requirements.find((x) => x.id === id)?.status;
const milestone = (r: Ran, id: string) => r.after.milestones.find((m) => m.id === id);
/** Approval approved by Kim Chen, with the Condition set first. */
const conditioned = (definition?: ProcessDefinition) => {
  const set = ok(ready(definition), withCondition, actors.ana);
  return { set, approved: ok(set.state, decide("approval", "Approve"), actors.kim, at(11)) };
};

describe("conditions", () => {
  it("makes the owner's and the verifier's requirements from the outcome and the decider's text", () => {
    const required = conditional({ ...condition(), requires: { evidence: { min: 1 } } });
    expect(
      conditionRequirementsOf(ready(required), "legal", "Approve with conditions", "Send it"),
    ).toEqual([
      {
        id: "legal-condition-1-provide",
        name: "Send it",
        kind: "submission",
        description: hint,
        satisfiedBy: { any: true },
        assignment: { role: "Requester" },
        enforcement: "mandatory",
        requires: { evidence: { min: 1 } },
      },
      {
        id: "legal-condition-1-verify",
        name: "Confirm the condition was met: Send it",
        kind: "acknowledgement",
        dependsOn: ["legal-condition-1-provide"],
        distinctFrom: ["legal-condition-1-provide"],
        outcomes: [
          { name: "Accept", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["legal-condition-1-provide"] },
        ],
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
        enforcement: "mandatory",
      },
    ]);
  });

  it("a condition blocks the named milestone until verified", () => {
    const { set, approved } = conditioned();
    expect(status(set, "legal")).toBe("satisfied");
    expect(set.entry.detail.changes).toMatchObject([
      {
        kind: "added",
        requirementId: provide,
        origin: "condition",
        blocks: { milestone: "approved" },
      },
      { kind: "added", requirementId: verifyId, origin: "condition", decisionId: set.decision?.id },
    ]);
    expect(set.after.requirements.filter((r) => r.origin === "condition")).toMatchObject([
      { id: provide, status: "open", waitingOn: ["sam"] },
      { id: verifyId, status: "blocked", blockedBy: [provide] },
    ]);
    // The owner is asked; the verifier once the owner has submitted.
    expect(set.assignments.filter((a) => a.requirementId.startsWith("legal-"))).toEqual([
      { requirementId: provide, assigneeActorId: null, assigneeRole: "Requester" },
    ]);
    // It blocks the milestone it names and nothing else, and a later decision does not set it again.
    expect(milestone(approved, "reviewed")?.reached).toBe(true);
    expect(milestone(approved, "approved")?.blockedBy).toEqual([verifyId]);
    expect(approved.ended).toBeUndefined();
    const provided = ok(approved.state, decide(provide, "Submit"), actors.sam, at(12));
    expect(status(provided, verifyId)).toBe("open");
    expect(provided.assignments).toContainEqual({
      requirementId: verifyId,
      assigneeActorId: null,
      assigneeRole: "Legal",
      barredActorIds: ["sam"],
    });
    const verified = ok(provided.state, decide(verifyId, "Accept"), actors.lee, at(13));
    expect(milestone(verified, "approved")?.reached).toBe(true);
    expect(verified.ended).toEqual({ state: "approved" });
    expect(verified.after.conditions?.[0]?.status).toBe("met");
  });

  it("a condition on a milestone that is not final leaves the final one alone", () => {
    const set = ok(
      ready(conditional(condition({ milestone: "reviewed" }))),
      withCondition,
      actors.ana,
    );
    expect(milestone(set, "reviewed")?.blockedBy).toEqual([verifyId]);
    expect(milestone(set, "approved")?.blockedBy).toEqual(["approval"]);
    // A requirement added by command holds the final milestones only.
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
    };
    const added = ok(
      set.state,
      { command: "add-requirement", requirement: security, reason: "Large.", references },
      actors.kim,
      at(11),
    );
    expect(milestone(added, "reviewed")?.blockedBy).toEqual([verifyId]);
    expect(milestone(added, "approved")?.blockedBy).toEqual(["approval", "security"]);
  });

  it("closure blocks close-case and every final milestone", () => {
    const { approved } = conditioned(conditional(condition({ closure: true })));
    expect(milestone(approved, "approved")?.reached).toBe(false);
    expect(refused(approved.state, close, actors.kim, at(12)).code).toBe("close-blocked");
    expect(evaluate(approved.state, at(12), actors.kim).actions).not.toContainEqual(
      expect.objectContaining({ command: "close-case" }),
    );
    // Provided but not yet verified, it still holds close-case; waived, it is met and holds nothing.
    const provided = ok(approved.state, decide(provide, "Submit"), actors.sam, at(12));
    expect(refused(provided.state, close, actors.kim, at(13)).code).toBe("close-blocked");
    const waived = ok(
      provided.state,
      { command: "waive-requirement", requirementId: verifyId, reason: "Seen it." },
      actors.kim,
      at(13),
    );
    expect(waived.after.conditions?.[0]?.status).toBe("met");
    expect(waived.ended).toEqual({ state: "approved" });
  });

  it("a condition on a milestone does not hold close-case, and reads ended once the case has", () => {
    const closed = ok(conditioned().approved.state, close, actors.kim, at(12));
    expect(closed.ended).toEqual({ state: "closed", reason: "No longer needed." });
    expect(closed.after.conditions?.[0]?.status).toBe("ended");
    expect(status(closed, provide)).toBe("ended");
  });

  it("a return on the deciding requirement withdraws its open conditions", () => {
    const { set } = conditioned();
    const returned = ok(
      set.state,
      decide("legal", "Return", { rationale: "The quote is out of date." }),
      actors.lee,
      at(12),
    );
    expect(status(returned, provide)).toBe("withdrawn");
    expect(status(returned, verifyId)).toBe("withdrawn");
    expect(returned.after.conditions?.[0]?.status).toBe("withdrawn");
    expect(milestone(returned, "approved")?.blockedBy).not.toContain(verifyId);
    expect(returned.supersededDecisionIds).toContain(set.decision?.id);
    // A decision taken on a withdrawn requirement is refused.
    expect(refused(returned.state, decide(provide, "Submit"), actors.sam, at(13)).message).toBe(
      "Provide the insurance certificate cannot be decided because it no longer applies.",
    );
    // A second condition on the same requirement takes the next number.
    expect(
      conditionRequirementsOf(returned.state, "legal", "Approve with conditions", "Send it").map(
        (r) => r.id,
      ),
    ).toEqual(["legal-condition-2-provide", "legal-condition-2-verify"]);
    // A condition already met stays met through the return.
    const provided = ok(set.state, decide(provide, "Submit"), actors.sam, at(12));
    const met = ok(provided.state, decide(verifyId, "Accept"), actors.lee, at(13));
    const after = ok(
      met.state,
      decide("legal", "Return", { rationale: "Again." }),
      actors.lee,
      at(14),
    );
    expect(status(after, verifyId)).toBe("satisfied");
    expect(after.after.conditions?.[0]?.status).toBe("met");
  });

  it("reopen and migration withdraw them too", () => {
    const { approved } = conditioned();
    const reopened = ok(
      approved.state,
      { command: "reopen-requirement", requirementId: "legal", reason: "Look again." },
      actors.kim,
      at(12),
    );
    expect(status(reopened, provide)).toBe("withdrawn");
    // A version without Legal review removes it, which supersedes its decisions.
    const v2: ProcessDefinition = {
      ...conditional(),
      requirements: conditional().requirements.filter((r) => r.id !== "legal"),
      milestones: [
        { id: "reviewed", name: "Reviewed", requires: ["documents", "budget"] },
        { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
      ],
      stages: [
        {
          id: "review",
          name: "Review",
          requirements: ["documents", "budget"],
          completesAt: "reviewed",
        },
        {
          id: "decision",
          name: "Decision",
          requirements: ["approval"],
          entersWhen: "reviewed",
          completesAt: "approved",
        },
      ],
    };
    const migrated = ok(
      approved.state,
      { command: "migrate-case", definition: v2 },
      actors.kim,
      at(12),
    );
    expect(
      migrated.state.changes
        .filter((c) => c.kind === "removed")
        .map((c) => "requirementId" in c && c.requirementId),
    ).toEqual(["legal"]);
    expect(status(migrated, provide)).toBe("withdrawn");
    expect(migrated.ended).toEqual({ state: "approved" });
    // A version that keeps Legal review keeps the condition: it goes with its decision, not a version.
    const kept = ok(
      approved.state,
      { command: "migrate-case", definition: { ...conditional(), name: "Purchase request 2" } },
      actors.kim,
      at(12),
    );
    expect(status(kept, provide)).toBe("open");
  });

  it("an override leaves a condition beside a veto standing", () => {
    // Under atLeast 2 one decider sets a condition and another vetoes: the override supersedes only the veto.
    const set = ok(
      ready(conditional(undefined, { satisfiedBy: { atLeast: 2 } })),
      withCondition,
      actors.ana,
    );
    const vetoed = ok(set.state, decide("legal", "Veto", { rationale: "No." }), actors.lee, at(11));
    const ada: Actor = {
      ...actors.kim,
      permissions: [...actors.kim.permissions, "project.override"],
    };
    const overridden = ok(
      vetoed.state,
      { command: "override-veto", requirementId: "legal", reason: "Covered." },
      ada,
      at(12),
    );
    expect(status(overridden, provide)).toBe("open");
    expect(overridden.after.conditions?.[0]?.status).toBe("open");
    // The override names the veto's decision, which set no condition, so the next one is the second.
    expect(
      conditionRequirementsOf(overridden.state, "legal", "Approve with conditions", "x")[0]?.id,
    ).toBe("legal-condition-2-provide");
    // A later decision on the same requirement does not set the first condition again.
    const second = ok(set.state, decide("legal", "Approve"), actors.lee, at(11));
    const act = { caseName: "Case 4", requirementId: "legal", outcome: "Approve" };
    expect(consequence(second.before, second.after, act)).not.toContain("sets the condition");
  });

  it("a condition is withdrawn while its requirement does not apply, and returns when it applies again", () => {
    const { set } = conditioned();
    const fact = (value: number) => ({ command: "set-fact", attribute: "amount", value }) as const;
    const small = ok(set.state, fact(100), actors.kim, at(11));
    expect(status(small, "legal")).toBe("withdrawn");
    expect(status(small, provide)).toBe("withdrawn");
    expect(small.after.conditions?.[0]?.status).toBe("withdrawn");
    expect(milestone(small, "approved")?.blockedBy).toEqual(["approval"]);
    // Withdrawn, it says why it was required and no longer what it blocks.
    const why = (r: typeof small) =>
      r.after.requirements.find((x) => x.id === provide)?.whyRequired;
    expect(why(small)).not.toContain("It blocks");
    const large = ok(small.state, fact(30000), actors.kim, at(12));
    expect(status(large, provide)).toBe("open");
    expect(why(large)).toMatch(/It blocks the Approved milestone until it is met\.$/);
    expect(large.after.conditions?.[0]?.status).toBe("open");
  });

  it("the verifier is someone other than the owner who submitted, and may send the submission back", () => {
    const { set } = conditioned();
    const both = {
      ...set.state,
      eligibility: { ...set.state.eligibility, [verifyId]: ["sam", "lee"] },
    };
    const provided = ok(both, decide(provide, "Submit"), actors.sam, at(12));
    expect(refused(provided.state, decide(verifyId, "Accept"), actors.sam, at(13)).code).toBe(
      "separation-of-duties",
    );
    const returned = ok(
      provided.state,
      decide(verifyId, "Return", { rationale: "The certificate has expired." }),
      actors.lee,
      at(13),
    );
    expect(status(returned, provide)).toBe("open");
    expect(status(returned, verifyId)).toBe("blocked");
    expect(returned.after.conditions?.[0]?.status).toBe("open");
  });

  it("a migration that drops the milestone an open condition blocks is refused", () => {
    const { set } = conditioned();
    const renamed: ProcessDefinition = {
      ...conditional(),
      milestones: conditional().milestones.map((m) =>
        m.id === "approved" ? { ...m, id: "done" } : m,
      ),
      stages: conditional().stages?.map((s) =>
        s.completesAt === "approved" ? { ...s, completesAt: "done" } : s,
      ),
    };
    expect(
      refused(set.state, { command: "migrate-case", definition: renamed }, actors.kim),
    ).toEqual({
      code: "condition-blocks-missing",
      message:
        "The Approved milestone is gone from the new version, and the condition Provide the insurance certificate still blocks it.",
    });
  });

  it("refuses a condition outcome without its text, and text with any other outcome", () => {
    const s = ready();
    expect(refused(s, decide("legal", "Approve with conditions"), actors.ana)).toEqual({
      code: "condition-required",
      message: "Approve with conditions on Legal review needs a condition.",
    });
    expect(
      refused(s, decide("legal", "Approve with conditions", { conditionText: "  " }), actors.ana)
        .code,
    ).toBe("condition-required");
    expect(
      refused(s, decide("legal", "Approve", { conditionText: "Send it" }), actors.ana),
    ).toEqual({
      code: "condition-unexpected",
      message: "Approve on Legal review takes no condition.",
    });
    const e = evaluate(s, at(10), actors.ana, "ana").requirements.find((r) => r.id === "legal");
    expect(e?.outcomes.find((o) => o.name === "Approve with conditions")).toEqual({
      name: "Approve with conditions",
      effect: "satisfies_with_condition",
      rationaleRequired: false,
      conditionHint: hint,
    });
    expect(e?.reasonHelp).toBe("Needed for Return and Veto.");
    expect(conditionRequirementsOf(s, "legal", "Approve", "Ignored")).toEqual([]);
  });
});

describe("conditions in verification", () => {
  const finding = (definition: ProcessDefinition, code: string) =>
    verify(definition, references)
      .findings.filter((f) => f.code === code)
      .map((f) => f.message);

  it("condition-missing: an outcome that sets a condition says what it is", () => {
    const missing = conditional();
    missing.requirements = missing.requirements.map((r) =>
      r.id === "legal"
        ? { ...r, outcomes: outcomes(undefined).map(({ condition: _, ...o }) => o) }
        : r,
    );
    expect(finding(missing, "condition-missing")).toEqual([
      "Approve with conditions on Legal review sets a condition but says nothing about it.",
    ]);
    expect(verify(missing, references).blocking).toBe(true);
    expect(finding(conditional(), "condition-missing")).toEqual([]);
    expect(verify(conditional(), references).blocking).toBe(false);
  });

  it("condition-unused: a condition on an outcome of another effect is never set", () => {
    const unused = withRequirement("legal", {
      outcomes: [{ name: "Approve", effect: "satisfies", condition: condition() }],
    });
    expect(finding(unused, "condition-unused")).toEqual([
      "Approve on Legal review carries a condition it never sets.",
    ]);
    expect(verify(unused, references).blocking).toBe(false);
  });

  it("names what a condition refers to that does not exist, and a verifier that is not a person", () => {
    const wrong = conditional({
      text: hint,
      owner: { role: "Auditor" },
      verifier: { members: ["nobody@example.org"] },
      blocks: { milestone: "signed" },
    });
    expect(finding(wrong, "unknown-reference")).toEqual([
      "Legal review refers to signed, which does not exist.",
      "Legal review refers to Auditor, which does not exist.",
      "Legal review refers to nobody@example.org, which does not exist.",
    ]);
  });

  it("a condition's deadline counts its days from the decision, and its escalation asks once overdue", () => {
    const timed = conditional({
      ...condition(),
      deadlineDays: 30,
      escalation: { afterHours: 24, to: { role: "Finance" } },
    });
    const set = ok(
      { ...ready(timed), escalationEligibility: { [provide]: ["kim"] } },
      withCondition,
      actors.ana,
    );
    const owner = (when: Date) =>
      evaluate(set.state, when).requirements.find((r) => r.id === provide);
    expect(owner(at(11))).toMatchObject({
      dueAt: at(730).toISOString(),
      overdue: false,
      waitingOn: ["sam"],
    });
    expect(owner(at(754))).toMatchObject({ overdue: true, waitingOn: ["sam", "kim"] });
    expect(set.timers).toContainEqual({ requirementId: provide, kind: "escalate", at: at(754) });
    expect(verify(timed, references).blocking).toBe(false);
  });

  it("escalation-without-deadline and whom it names reach a condition's escalation", () => {
    const untimed = conditional({
      ...condition(),
      escalation: { afterHours: 24, to: { role: "Board" } },
    });
    expect(finding(untimed, "escalation-without-deadline")).toEqual([
      "The condition of Approve with conditions on Legal review escalates after its deadline but has none.",
    ]);
    expect(finding(untimed, "unknown-reference")).toEqual([
      "The condition of Approve with conditions on Legal review refers to Board, which does not exist.",
    ]);
  });

  it("a definition taking a reserved id is refused", () => {
    const taken: ProcessDefinition = {
      ...purchaseRequest,
      requirements: [
        ...purchaseRequest.requirements,
        {
          ...(purchaseRequest.requirements[0] as Requirement),
          id: "legal-condition-1-provide",
          name: "Insurance",
        },
      ],
    };
    expect(finding(taken, "duplicate-id")).toEqual([
      "Insurance takes the id legal-condition-1-provide, which conditions use.",
    ]);
    expect(verify(taken, references).blocking).toBe(true);
    const inline: Requirement = {
      ...(purchaseRequest.requirements[0] as Requirement),
      id: "x-condition-3-verify",
      name: "Check",
    };
    expect(
      verifyRequirement(inline, purchaseRequest, references).findings.map((f) => f.message),
    ).toContain("Check takes the id x-condition-3-verify, which conditions use.");
    // The number may run to several digits; an id that only looks like one is free.
    const ids = (...list: string[]) =>
      finding(
        {
          ...taken,
          requirements: [
            ...purchaseRequest.requirements,
            ...list.map((id) => ({ ...inline, id, name: id })),
          ],
        },
        "duplicate-id",
      );
    expect(ids("x-condition-12-verify")).toEqual([
      "x-condition-12-verify takes the id x-condition-12-verify, which conditions use.",
    ]);
    expect(
      ids("legal-condition-provide", "legal-condition-1-provide-x", "legal-condition-0-verify"),
    ).toEqual([]);
  });
});

describe("how conditions are said", () => {
  it("writes the sentences of conditions by the rules", () => {
    const hint = "Name what the vendor must send.";
    const withCondition = (blocks: { milestone: string } | { closure: true }) =>
      withRequirement("legal", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          {
            name: name.outcome,
            effect: "satisfies_with_condition",
            condition: {
              text: hint,
              owner: { role: "Finance" },
              verifier: { role: "Legal" },
              blocks,
            },
          },
          { name: "Return", effect: "returns", returns: ["documents"] },
        ],
      });
    const sampleActors = { ...names, actors: { ...names.actors, lee: name.actor } };
    const provide = "legal-condition-1-provide";
    const verifier = "legal-condition-1-verify";
    const start = (blocks: { milestone: string } | { closure: true } = { milestone: "approved" }) =>
      caseWith({
        definition: withCondition(blocks),
        names: sampleActors,
        evidence: [
          document(2, "documents", "doc-quote", "v1"),
          document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
        ],
        decisions: [
          decision(3, "documents", "ana", { outcome: "Submit" }),
          decision(3, "budget", "sam"),
        ],
        eligibility: { ...caseWith().eligibility, [provide]: ["sam"], [verifier]: ["lee"] },
        delegations: [
          { from: "lee", to: "kim", kinds: ["review"], startsAt: at(0), endsAt: at(240) },
        ],
        lastSequence: 3,
      });
    const step = (state: CaseState, input: Parameters<typeof run>[1], who: Actor, when = 4) => {
      const r = run(state, input, who, at(when));
      if (!r.ok) throw new Error(r.refusal.message);
      return r;
    };
    const decide = (requirementId: string, outcome: string, more = {}) =>
      ({
        command: "decide",
        requirementId,
        decisionId: `w-${requirementId}-${outcome}`,
        outcome,
        ...more,
      }) as const;
    const setting = decide("legal", name.outcome, { conditionText: name.field });
    const set = step(start(), setting, actors.lee);
    const closure = step(start({ closure: true }), setting, actors.lee);
    const behalf = step(start(), { ...setting, onBehalfOf: "lee" }, actors.kim);
    const approved = step(set.state, decide("approval", "Approve"), actors.kim, 5);
    const provided = step(set.state, decide(provide, "Submit"), actors.sam, 6);
    const met = step(provided.state, decide(verifier, "Accept"), actors.lee, 30);
    const waive = {
      command: "waive-requirement",
      requirementId: verifier,
      reason: "Seen.",
    } as const;
    const waived = step(provided.state, waive, actors.kim, 54);
    const returned = step(
      set.state,
      decide("legal", "Return", { rationale: "Again" }),
      actors.lee,
      76,
    );
    const fact = { command: "set-fact", attribute: "amount", value: 100 } as const;
    const small = step(set.state, fact, actors.kim, 5);
    const closed = step(set.state, { command: "close-case", reason: "Done." }, actors.kim, 5);
    const req = (r: typeof set, id: string) => r.after.requirements.find((x) => x.id === id);
    const sentence = (r: typeof set) => r.after.conditions?.[0]?.sentence as string;
    const entry: HistorySentenceEntry = {
      command: "decide",
      process_version_id: "pv1",
      requirement_id: "legal",
      decision_id: "w",
      attribute_value_id: null,
      actor_id: "lee",
      authority: "eligibility",
      on_behalf_of_actor_id: null,
      channel: "email",
      reason: "Looks fine otherwise",
      milestones_before: [],
      milestones_after: [],
      open_requirements_after: [],
      milestone_names_after: [],
      evidence_ids: [],
      detail: { changes: set.entry.detail.changes },
    };
    const historyNames = {
      actors: sampleActors.actors,
      requirements: { legal: name.requirement, security: name.other },
      milestones: {},
      attributes: {},
      outcomes: { w: name.outcome },
      evidence: {},
      values: {},
      processVersions: {},
    };
    const added = {
      kind: "added",
      requirementId: "security",
      spec: set.state.definition.requirements[0],
      sequence: 2,
      at: at(2).toISOString(),
      by: "kim",
    } as const;
    const sentences = [
      req(set, provide)?.whyRequired as string,
      req(set, verifier)?.whyRequired as string,
      asks(set.state, at(4), actors.sam).get(provide)?.ask as string,
      asks(provided.state, at(6), actors.lee).get(verifier)?.ask as string,
      sentence(set),
      sentence(closure),
      sentence(behalf),
      sentence(met),
      sentence(waived),
      sentence(returned),
      req(returned, provide)?.explanation as string,
      sentence(small),
      req(small, provide)?.explanation as string,
      sentence(closed),
      ...approved.after.milestones.map((m) => m.explanation),
      ...approved.after.blockers,
      `${name.outcome} ${consequence(set.before, set.after, { caseName: "Case 4", requirementId: "legal", outcome: name.outcome })}`,
      historySentence(entry, historyNames),
      historySentence(
        {
          ...entry,
          command: "add_requirement",
          reason: null,
          requirement_id: "security",
          detail: { changes: [added] },
        },
        historyNames,
      ),
    ];
    const setThis = `${name.actor} set a condition on Legal review on 1 May 2026: ${name.field}.`;
    expect(sentences).toEqual([
      `${setThis} ${hint} It blocks the Approved milestone until it is met.`,
      setThis,
      `Meet the condition ${name.field}.`,
      `Verify the condition ${name.field}.`,
      `${setThis} It blocks the Approved milestone until it is met.`,
      `${setThis} It blocks the end of the case until it is met.`,
      // Under a delegation it names the Actor acted for.
      `${setThis} It blocks the Approved milestone until it is met.`,
      `${setThis} It was met on 2 May 2026.`,
      `${setThis} It was met on 3 May 2026.`,
      `${setThis} It was withdrawn on 4 May 2026, when the decision that set it was superseded.`,
      `${name.field} was withdrawn on 4 May 2026, when the decision that set it was superseded.`,
      `${setThis} It is withdrawn while Legal review does not apply.`,
      `${name.field} is withdrawn while Legal review does not apply.`,
      `${setThis} It ended with the case.`,
      "The Reviewed milestone has been reached.",
      `The Approved milestone waits for the condition ${name.field}, which is waiting on Sam Lee.`,
      `The Approved milestone waits for the condition ${name.field}, which is waiting on Sam Lee.`,
      `${name.outcome} satisfies Legal review, sets the condition ${name.field}, opens Approval, and reaches the Reviewed milestone. Waiting on Kim Chen for Approval and on Sam Lee for ${name.field}.`,
      `${name.actor} chose ${name.outcome} on ${name.requirement} by email: ${name.field}. Looks fine otherwise.`,
      `${name.actor} added ${name.other} by email.`,
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      ...definitionNames(withCondition({ closure: true })),
      "Sam Lee",
      "Kim Chen",
    ]);
  });
});
