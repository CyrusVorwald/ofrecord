import type { ProcessDefinition, Requirement, Test } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { attributeUses, definitionSentences } from "./definition-sentences.ts";
import {
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import { refusals } from "./refusals.ts";
import { memberKey, verify, verifyRequirement } from "./verify.ts";

const messages = (definition: ProcessDefinition, code: string) =>
  verify(definition, references)
    .findings.filter((f) => f.code === code)
    .map((f) => f.message);

const level = (definition: ProcessDefinition, code: string) =>
  verify(definition, references).findings.find((f) => f.code === code)?.level;

const when = (attribute: string, is: Test["is"]): Test => ({ attribute, is });

describe("verify", () => {
  it("flags a version where a final Milestone does not require a mandatory Requirement", () => {
    const bypass = withMilestone("reviewed", { requires: ["documents", "budget"] });
    const report = verify(bypass, references);
    expect(report.blocking).toBe(true);
    expect(messages(bypass, "mandatory-bypass")).toEqual([
      "A case can reach the Approved milestone without Legal review, which is marked as mandatory.",
    ]);
  });

  it("passes the purchase request with the ok findings", () => {
    const report = verify(purchaseRequest, references);
    expect(report.blocking).toBe(false);
    expect(report.findings.map((f) => f.code).sort()).toEqual([
      "applicability-explained",
      "mandatory-holds",
      "sod-unverified",
    ]);
    expect(messages(purchaseRequest, "mandatory-holds")).toEqual([
      "Every approved case passes Legal review.",
    ]);
    expect(messages(purchaseRequest, "applicability-explained")).toEqual([
      "Legal review applies when Amount is at least 25,000, under Procurement policy.",
    ]);
    expect(messages(purchaseRequest, "sod-unverified")).toEqual([
      "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not verified.",
    ]);
  });

  it("dependency-cycle", () => {
    const cycle = withRequirement("documents", { dependsOn: ["budget"] });
    expect(messages(cycle, "dependency-cycle")).toEqual([
      "Budget review and Quote and justification each wait for the other.",
    ]);
    expect(level(cycle, "dependency-cycle")).toBe("blocking");
    const self = withRequirement("budget", { dependsOn: ["budget"] });
    expect(messages(self, "dependency-cycle")).toEqual(["Budget review waits for itself."]);
    const stageEntry: ProcessDefinition = {
      ...purchaseRequest,
      stages: [
        {
          id: "decision",
          name: "Decision",
          requirements: ["approval", "budget"],
          entersWhen: "reviewed",
          completesAt: "approved",
        },
      ],
    };
    // A cycle through a milestone names it and points at the requirements only.
    expect(
      verify(stageEntry, references).findings.filter((f) => f.code === "dependency-cycle"),
    ).toEqual([
      {
        code: "dependency-cycle",
        level: "blocking",
        message: "Reviewed and Budget review each wait for the other.",
        requirementIds: ["budget"],
      },
    ]);
  });

  it("unknown-reference", () => {
    // A member is matched by email without regard to case.
    expect(memberKey("Sam@Example.ORG")).toBe("sam@example.org");
    expect(
      messages(
        withRequirement("budget", { assignment: { members: ["SAM@example.org"] } }),
        "unknown-reference",
      ),
    ).toEqual([]);
    expect(
      messages(withRequirement("budget", { assignment: { role: "Nobody" } }), "unknown-reference"),
    ).toEqual(["Budget review refers to Nobody, which does not exist."]);
    expect(
      messages(withRequirement("budget", { dependsOn: ["ghost"] }), "unknown-reference"),
    ).toEqual(["Budget review refers to ghost, which does not exist."]);
    // Said even when no Return outcome repeats the dependency.
    expect(
      messages(
        withRequirement("budget", {
          dependsOn: ["ghost"],
          outcomes: [{ name: "Approve", effect: "satisfies" }],
        }),
        "unknown-reference",
      ),
    ).toEqual(["Budget review refers to ghost, which does not exist."]);
    expect(
      messages(
        { ...purchaseRequest, impact: { perRequirement: { budget: { onFactChange: "keep" } } } },
        "unknown-reference",
      ),
    ).toEqual([]);
    expect(messages({ ...purchaseRequest, intake: "nope" }, "unknown-reference")).toEqual([
      "Purchase request refers to nope, which does not exist.",
    ]);
    expect(
      messages(
        withMilestone("reviewed", { requires: ["documents", "budget", "legal", "x"] }),
        "unknown-reference",
      ),
    ).toEqual(["Reviewed refers to x, which does not exist."]);
    expect(
      messages(
        {
          ...purchaseRequest,
          stages: purchaseRequest.stages?.map((s) => ({ ...s, completesAt: "gone" })),
        },
        "unknown-reference",
      ),
    ).toEqual([
      "The Review stage completes at a milestone that does not exist.",
      "The Decision stage completes at a milestone that does not exist.",
    ]);
    expect(
      messages(
        withRequirement("legal", { appliesWhen: { all: [when("size", "-")] } }),
        "unknown-reference",
      ),
    ).toEqual(["Legal review refers to size, which does not exist."]);
    expect(
      messages(
        withRequirement("legal", {
          requires: { forms: ["vendor-questionnaire", "purchase-request"] },
          discretionary: true,
          plannableBy: ["Buyer", "Requester"],
        }),
        "unknown-reference",
      ),
    ).toEqual([
      "Legal review refers to vendor-questionnaire, which does not exist.",
      "Legal review refers to Buyer, which does not exist.",
    ]);
    expect(level(withRequirement("budget", { cites: ["missing"] }), "unknown-reference")).toBe(
      "blocking",
    );
    const base = withRequirement(
      "approval",
      {
        distinctFrom: ["ghost1"],
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["ghost2"] },
        ],
      },
      withRequirement("budget", { requires: { documents: [{ type: "memo" }] } }),
    );
    const everywhere: ProcessDefinition = {
      ...base,
      stages: base.stages?.map((s) =>
        s.id === "review"
          ? { ...s, requirements: [...s.requirements, "ghost3"] }
          : { ...s, entersWhen: "ghost4" },
      ),
      impact: { perRequirement: { ghost5: { onFactChange: "keep" } } },
    };
    expect(messages(everywhere, "unknown-reference")).toEqual([
      "Budget review refers to memo, which does not exist.",
      "Approval refers to ghost1, which does not exist.",
      "Approval refers to ghost2, which does not exist.",
      "Review refers to ghost3, which does not exist.",
      "Decision refers to ghost4, which does not exist.",
      "Purchase request refers to ghost5, which does not exist.",
    ]);
    // A Member's email is matched without regard to case, as the service resolves eligibility.
    expect(
      messages(
        withRequirement("budget", { assignment: { members: ["Ana@Example.org"] } }),
        "unknown-reference",
      ),
    ).toEqual([]);
    expect(
      messages(
        withRequirement("budget", { assignment: { members: ["nobody@example.org"] } }),
        "unknown-reference",
      ),
    ).toEqual(["Budget review refers to nobody@example.org, which does not exist."]);
  });

  it("unsatisfiable", () => {
    expect(
      messages(
        withRequirement("budget", {
          assignment: { members: ["ana@example.org"] },
          satisfiedBy: { atLeast: 2 },
        }),
        "unsatisfiable",
      ),
    ).toEqual([
      "Budget review can never be satisfied: it asks for 2 decisions but names 1 person.",
    ]);
    const twoMembers = { members: ["ana@example.org", "sam@example.org"] };
    expect(
      messages(
        withRequirement("budget", { assignment: twoMembers, satisfiedBy: { atLeast: 3 } }),
        "unsatisfiable",
      ),
    ).toEqual([
      "Budget review can never be satisfied: it asks for 3 decisions but names 2 people.",
    ]);
    expect(
      messages(
        withRequirement("budget", { assignment: twoMembers, satisfiedBy: { atLeast: 2 } }),
        "unsatisfiable",
      ),
    ).toEqual([]);
    expect(
      messages(withRequirement("budget", { satisfiedBy: { all: true } }), "unsatisfiable"),
    ).toEqual([
      "Budget review can never be satisfied: everyone designated must decide it, but a role names no one in particular.",
    ]);
    expect(
      messages(withRequirement("budget", { assignment: { members: [] } }), "unsatisfiable"),
    ).toEqual(["Budget review can never be satisfied: no one is asked to decide it."]);
    expect(
      messages(withRequirement("budget", { assignment: { role: "  " } }), "unsatisfiable"),
    ).toEqual(["Budget review can never be satisfied: no one is asked to decide it."]);
    expect(
      messages(
        withRequirement("budget", {
          assignment: { members: ["Ana@example.org", "ana@example.org"] },
          satisfiedBy: { atLeast: 2 },
        }),
        "unsatisfiable",
      ),
    ).toEqual([
      "Budget review can never be satisfied: it asks for 2 decisions but names 1 person.",
    ]);
  });

  it("no-final", () => {
    const none: ProcessDefinition = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.map((r) =>
        r.id === "approval" ? { ...r, outcomes: [{ name: "Approve", effect: "satisfies" }] } : r,
      ),
      milestones: purchaseRequest.milestones.map((m) => ({
        id: m.id,
        name: m.name,
        requires: m.requires,
      })),
    };
    expect(messages(none, "no-final")).toEqual(["No milestone or outcome ends the case."]);
    // With no approved milestone, no mandatory requirement is said to hold.
    expect(messages(none, "mandatory-holds")).toEqual([]);
    // A rejecting outcome ends a case without a final milestone, and a final milestone without one.
    const rejecting = { ...none, requirements: purchaseRequest.requirements };
    expect(messages(rejecting, "no-final")).toEqual([]);
    expect(messages({ ...purchaseRequest, requirements: none.requirements }, "no-final")).toEqual(
      [],
    );
  });

  it("never-satisfies", () => {
    expect(
      messages(
        withRequirement("approval", { outcomes: [{ name: "Reject", effect: "rejects" }] }),
        "never-satisfies",
      ),
    ).toEqual(["Approval has no outcome that satisfies it."]);
  });

  it("non-human-judgement", () => {
    const agent = withRequirement("budget", {
      assignment: { agent: "bot" } as unknown as Requirement["assignment"],
    });
    expect(messages(agent, "non-human-judgement")).toEqual([
      "Budget review is a review, so it must be decided by a person.",
    ]);
    const automation = withRequirement("approval", {
      assignment: { automation: "x" } as unknown as Requirement["assignment"],
    });
    expect(messages(automation, "non-human-judgement")).toEqual([
      "Approval is an approval, so it must be decided by a person.",
    ]);
    const submission = withRequirement("documents", {
      assignment: { agent: "bot" } as unknown as Requirement["assignment"],
    });
    expect(messages(submission, "non-human-judgement")).toEqual([]);
    const unknown = withRequirement("budget", {
      assignment: {} as unknown as Requirement["assignment"],
    });
    expect(messages(unknown, "non-human-judgement")).toEqual([]);
  });

  it("duplicate-document-role", () => {
    const twice = withRequirement("documents", {
      requires: { documents: [{ type: "quote" }, { type: "quote" }] },
    });
    expect(messages(twice, "duplicate-document-role")).toEqual([
      "Quote and justification asks for quote twice without telling them apart.",
    ]);
    const roles = withRequirement("documents", {
      requires: {
        documents: [
          { type: "quote", role: "primary" },
          { type: "quote", role: "alternate" },
        ],
      },
    });
    expect(messages(roles, "duplicate-document-role")).toEqual([]);
    // A role tells entries apart whatever their types, so two types may not share one.
    const shared = withRequirement("documents", {
      requires: {
        documents: [
          { type: "quote", role: "signed copy" },
          { type: "justification", role: "signed copy" },
        ],
      },
    });
    expect(messages(shared, "duplicate-document-role")).toEqual([
      "Quote and justification asks for signed copy twice without telling them apart.",
    ]);
  });

  it("sod-self-reference", () => {
    expect(
      messages(withRequirement("approval", { distinctFrom: ["approval"] }), "sod-self-reference"),
    ).toEqual(["Approval cannot require a different decider from itself."]);
    // A rule naming only itself or an unknown id has no partner to order or verify.
    for (const distinctFrom of [["approval"], ["ghost"]]) {
      const lone = withRequirement("approval", { distinctFrom });
      expect(messages(lone, "sod-unordered")).toEqual([]);
      expect(messages(lone, "sod-unverified")).toEqual([]);
    }
  });

  it("sod-unordered", () => {
    const unordered = withRequirement("budget", { distinctFrom: ["legal"] });
    expect(messages(unordered, "sod-unordered")).toEqual([
      "Budget review must be decided by someone other than the decider of Legal review, but Legal review may not be decided first.",
    ]);
    expect(level(unordered, "sod-unordered")).toBe("warning");
    expect(messages(purchaseRequest, "sod-unordered")).toEqual([]);
  });

  it("unreachable-milestone", () => {
    const never = withRequirement("legal", {
      appliesWhen: {
        all: [
          when("amount", [{ op: ">=", value: 25000 }]),
          when("amount", [{ op: "<", value: 1000 }]),
        ],
      },
    });
    expect(messages(never, "unreachable-milestone")).toEqual([
      "The Reviewed milestone requires Legal review, which never applies.",
    ]);
    const nullAndValue = withRequirement("legal", {
      appliesWhen: { all: [when("vendor", [null]), when("vendor", ["Acme"])] },
    });
    expect(messages(nullAndValue, "unreachable-milestone")).toHaveLength(1);
    const notCovers = withRequirement("legal", {
      appliesWhen: { all: [when("vendor", ["Acme"]), when("vendor", { not: ["Acme"] })] },
    });
    expect(messages(notCovers, "unreachable-milestone")).toHaveLength(1);
    expect(messages(purchaseRequest, "unreachable-milestone")).toEqual([]);
    // Each is met only by a value beside a literal or between two of them.
    for (const all of [
      [when("amount", [{ op: ">", value: 5 }])],
      [when("amount", [{ op: "<", value: -5 }])],
      [
        when("amount", [{ op: "<", value: 6 }]),
        when("amount", { not: [10] }),
        when("amount", [{ op: ">", value: 5 }]),
      ],
      [when("vendor", "-")],
      [when("vendor", ["Acme"])],
      [when("urgent", { not: [true] })],
    ]) {
      expect(
        messages(withRequirement("legal", { appliesWhen: { all } }), "unreachable-milestone"),
      ).toEqual([]);
    }
  });

  it("plannable-not-discretionary", () => {
    const named = withRequirement("legal", { plannableBy: ["Requester"] });
    expect(messages(named, "plannable-not-discretionary")).toEqual([
      "Legal review names who may add it, but it is not discretionary.",
    ]);
    const discretionary = withRequirement("legal", {
      plannableBy: ["Requester"],
      discretionary: true,
    });
    expect(messages(discretionary, "plannable-not-discretionary")).toEqual([]);
  });

  it("milestone-requires-discretionary", () => {
    const disc = withRequirement("legal", { discretionary: true });
    expect(messages(disc, "milestone-requires-discretionary")).toEqual([
      "The Reviewed milestone requires Legal review, which is only added when needed.",
    ]);
    expect(messages(disc, "mandatory-bypass")).toEqual([]);
  });

  it("holds mandatory requirements to approved milestones only", () => {
    const dropped: ProcessDefinition = {
      ...purchaseRequest,
      milestones: [
        ...purchaseRequest.milestones,
        { id: "dropped", name: "Dropped", requires: ["documents"], final: "closed" },
      ],
    };
    expect(messages(dropped, "mandatory-bypass")).toEqual([]);
  });

  it("return-empty and return-self", () => {
    const empty = withRequirement("documents", {
      outcomes: [
        { name: "Submit", effect: "satisfies" },
        { name: "Return", effect: "returns" },
      ],
    });
    expect(messages(empty, "return-empty")).toEqual([
      "Quote and justification has a return outcome that returns nothing.",
    ]);
    const self = withRequirement("approval", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["approval"] },
      ],
    });
    expect(messages(self, "return-self")).toEqual(["Approval cannot return itself."]);
    const defaulted = withRequirement("approval", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns" },
      ],
    });
    expect(messages(defaulted, "return-empty")).toEqual([]);
  });

  it("stage-membership", () => {
    const twice: ProcessDefinition = {
      ...purchaseRequest,
      stages: [
        ...(purchaseRequest.stages ?? []),
        { id: "extra", name: "Extra", requirements: ["budget"], completesAt: "reviewed" },
      ],
    };
    expect(messages(twice, "stage-membership")).toEqual([
      "Budget review is in more than one stage.",
    ]);
  });

  it("duplicate-id", () => {
    const [, budget] = purchaseRequest.requirements;
    const [review] = purchaseRequest.stages ?? [];
    const [reviewed] = purchaseRequest.milestones;
    const requirements = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, { ...budget, name: "Other budget" }],
    } as ProcessDefinition;
    const stages = {
      ...purchaseRequest,
      stages: [...(purchaseRequest.stages ?? []), { ...review, name: "Other stage" }],
    } as ProcessDefinition;
    const milestones = {
      ...purchaseRequest,
      milestones: [...purchaseRequest.milestones, { ...reviewed, name: "Other reviewed" }],
    } as ProcessDefinition;
    for (const [definition, message] of [
      [requirements, "Two requirements share the id budget."],
      [stages, "Two stages share the id review."],
      [milestones, "Two milestones share the id reviewed."],
    ] as const) {
      expect(verify(definition, references).blocking).toBe(true);
      expect(messages(definition, "duplicate-id")).toEqual([message]);
      expect(level(definition, "duplicate-id")).toBe("blocking");
    }
    expect(messages(purchaseRequest, "duplicate-id")).toEqual([]);
    // A requirement and a milestone may share an id.
    const shared = withMilestone("reviewed", { id: "budget" });
    expect(messages({ ...shared, stages: [] }, "duplicate-id")).toEqual([]);
  });

  it("reads a dependency named twice as one", () => {
    const twice = withRequirement("budget", { dependsOn: ["documents", "documents"] });
    expect(verify(twice, references).blocking).toBe(false);
    expect(definitionSentences(twice, references).requirements.budget).toBe(
      "Budget review: a review by anyone with the Finance role, after Quote and justification, under Procurement policy, due within 72 hours.",
    );
  });

  it("test-type-mismatch", () => {
    expect(
      messages(
        withRequirement("legal", { appliesWhen: { all: [when("amount", ["big"])] } }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Amount with text, which it is not."]);
    expect(
      messages(
        withRequirement("legal", {
          appliesWhen: { all: [when("vendor", [{ op: ">", value: "A" }])] },
        }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Vendor with text, which it is not."]);
    expect(
      messages(
        withRequirement("legal", { appliesWhen: { all: [when("urgent", [1])] } }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Urgent with a number, which it is not."]);
    expect(
      messages(
        withRequirement("legal", { appliesWhen: { all: [when("urgent", [true])] } }),
        "test-type-mismatch",
      ),
    ).toEqual([]);
    // Null fits any attribute, text a text one, and "is set" names no literal.
    for (const t of [
      when("amount", [null]),
      when("vendor", [null]),
      when("vendor", ["Acme"]),
      when("amount", "-"),
      when("size", [1]),
    ]) {
      expect(
        messages(withRequirement("legal", { appliesWhen: { all: [t] } }), "test-type-mismatch"),
      ).toEqual([]);
    }
    // One ordered comparison in a list is enough to need a number.
    expect(
      messages(
        withRequirement("legal", {
          appliesWhen: { all: [when("vendor", ["Acme", { op: ">", value: "B" }])] },
        }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Vendor with text, which it is not."]);
  });

  it("applicability-explained without policies and with lists", () => {
    const d = withRequirement("legal", {
      cites: [],
      appliesWhen: {
        all: [
          when("category", ["services", "works"]),
          when("urgent", { not: [true] }),
          when("vendor", "-"),
        ],
      },
    });
    expect(messages(d, "applicability-explained")).toEqual([
      "Legal review applies when Category is services or works, Urgent is not yes, and Vendor is set.",
    ]);
    const { cites: _cites, ...uncited } = d.requirements.find(
      (r) => r.id === "legal",
    ) as Requirement;
    const noCites = {
      ...d,
      requirements: d.requirements.map((r) => (r.id === "legal" ? uncited : r)),
    };
    expect(messages(noCites, "applicability-explained")).toEqual(
      messages(d, "applicability-explained"),
    );
  });

  it("orders blocking findings first, then warnings, then the rest, each by code", () => {
    const report = verify(
      withRequirement(
        "budget",
        { distinctFrom: ["legal"] },
        withMilestone("reviewed", { requires: ["documents", "budget"] }),
      ),
      references,
    );
    expect(report.findings.map((f) => [f.level, f.code])).toEqual([
      ["blocking", "mandatory-bypass"],
      ["warning", "sod-unordered"],
      ["ok", "applicability-explained"],
      ["ok", "sod-unverified"],
    ]);
  });

  it("verifies one Requirement added inline", () => {
    const report = verifyRequirement(
      {
        id: "security",
        name: "Security review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Nobody" },
      },
      purchaseRequest,
      references,
    );
    expect(report.blocking).toBe(true);
    expect(report.findings.map((f) => f.message)).toEqual([
      "Security review refers to Nobody, which does not exist.",
    ]);
    const finance = verifyRequirement(
      {
        id: "security",
        name: "Security review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Finance" },
      },
      purchaseRequest,
      { ...references, roles: references.roles.filter((x) => x !== "Legal") },
    );
    expect(finance.findings).toEqual([]);
    // A requirement already in the version replaces it, and what the rest gets wrong is not its own.
    const budget = purchaseRequest.requirements.find((r) => r.id === "budget") as Requirement;
    expect(
      verifyRequirement(
        { ...budget, name: "Budget check" },
        { ...purchaseRequest, intake: "nope" },
        references,
      ).findings,
    ).toEqual([]);
  });
});

describe("deadlines from a fact and escalation", () => {
  const accepted = { slug: "accepted", name: "Audit accepted", type: "date" } as const;
  const refs = {
    ...references,
    roles: [...references.roles, "Finance lead"],
    attributes: [
      ...references.attributes,
      accepted,
      { slug: "visits", name: "Site visits", type: "date" as const, multiValue: true },
    ],
  };
  const budget = (patch: Partial<Requirement>) =>
    withRequirement("budget", { deadlineHours: undefined, ...patch });
  const escalating = (patch: Partial<Requirement> = {}) =>
    budget({
      deadlineHours: 72,
      escalation: { afterHours: 48, to: { role: "Finance lead" } },
      ...patch,
    });
  const found = (definition: ProcessDefinition, code: string) =>
    verify(definition, refs)
      .findings.filter((f) => f.code === code)
      .map((f) => [f.level, f.message]);
  const fromAudit = budget({ deadlineFrom: { fact: "accepted", months: 6 } });

  it("deadline-fact-type", () => {
    expect(
      found(budget({ deadlineFrom: { fact: "vendor", months: 6 } }), "deadline-fact-type"),
    ).toEqual([
      ["blocking", "Budget review counts its deadline from Vendor, which is not a date."],
    ]);
    expect(
      found(budget({ deadlineFrom: { fact: "visits", months: 6 } }), "deadline-fact-type"),
    ).toEqual([
      [
        "blocking",
        "Budget review counts its deadline from Site visits, which holds several dates.",
      ],
    ]);
    expect(found(fromAudit, "deadline-fact-type")).toEqual([]);
  });

  it("deadline-twice", () => {
    expect(
      found(
        budget({ deadlineHours: 72, deadlineFrom: { fact: "accepted", months: 6 } }),
        "deadline-twice",
      ),
    ).toEqual([["blocking", "Budget review has two deadlines. Keep one."]]);
    expect(found(fromAudit, "deadline-twice")).toEqual([]);
  });

  it("deadline-empty", () => {
    expect(
      found(budget({ deadlineFrom: { fact: "accepted", months: 0 } }), "deadline-empty"),
    ).toEqual([["blocking", "Budget review is due 0 days after Audit accepted."]]);
    expect(found(fromAudit, "deadline-empty")).toEqual([]);
    expect(
      found(budget({ deadlineFrom: { fact: "accepted", days: 1 } }), "deadline-empty"),
    ).toEqual([]);
  });

  it("escalation-without-deadline", () => {
    expect(
      found(
        budget({ escalation: { afterHours: 48, to: { role: "Finance lead" } } }),
        "escalation-without-deadline",
      ),
    ).toEqual([["blocking", "Budget review escalates after its deadline but has none."]]);
    expect(found(escalating(), "escalation-without-deadline")).toEqual([]);
  });

  it("escalation-under-all", () => {
    const all = escalating({
      assignment: { members: ["sam@example.org"] },
      satisfiedBy: { all: true },
    });
    expect(found(all, "escalation-under-all")).toEqual([
      [
        "blocking",
        "Budget review escalates, but asks everyone it names, so no one it adds can decide it.",
      ],
    ]);
    expect(found(escalating(), "escalation-under-all")).toEqual([]);
  });

  it("escalation-to-same", () => {
    expect(
      found(
        escalating({ escalation: { afterHours: 48, to: { role: "Finance" } } }),
        "escalation-to-same",
      ),
    ).toEqual([["warning", "Budget review escalates to the people it already asks."]]);
    expect(found(escalating(), "escalation-to-same")).toEqual([]);
  });

  it("unknown-reference and unsatisfiable reach the fact and the escalation", () => {
    expect(
      found(
        budget({
          deadlineFrom: { fact: "closing", months: 6 },
          escalation: { afterHours: 1, to: { role: "Board" } },
        }),
        "unknown-reference",
      ),
    ).toEqual([
      ["blocking", "Budget review refers to closing, which does not exist."],
      ["blocking", "Budget review refers to Board, which does not exist."],
    ]);
    expect(
      found(
        escalating({ escalation: { afterHours: 1, to: { members: ["kim@example.org"] } } }),
        "unknown-reference",
      ),
    ).toEqual([["blocking", "Budget review refers to kim@example.org, which does not exist."]]);
    expect(
      found(escalating({ escalation: { afterHours: 1, to: { members: [] } } }), "unsatisfiable"),
    ).toEqual([["blocking", "Budget review can never be satisfied: its escalation asks no one."]]);
    expect(verify(escalating(), refs).blocking).toBe(false);
  });
});

describe("attributeUses", () => {
  it("names the requirements that test an attribute, and the refusal to archive it says where", () => {
    expect(attributeUses(purchaseRequest, "amount")).toEqual(["Legal review"]);
    expect(attributeUses(purchaseRequest, "vendor")).toEqual([]);
    const both = withRequirement("legal", {
      appliesWhen: {
        all: [
          { attribute: "amount", is: [{ op: ">=", value: 1 }] },
          { attribute: "vendor", is: "-" },
        ],
      },
    });
    expect(attributeUses(both, "vendor")).toEqual(["Legal review"]);
    const uses = [{ process: purchaseRequest.name, requirements: ["Legal review"] }];
    expect(refusals.attributeInUse("Amount", uses, ["Purchase request"]).message).toBe(
      "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it there to archive Amount.",
    );
    expect(refusals.attributeInUse("Vendor", [], ["Purchase request"]).message).toBe(
      "The form Purchase request sets Vendor. Remove it there to archive Vendor.",
    );
  });
});
