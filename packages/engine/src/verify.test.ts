import type { ProcessDefinition, Requirement, Test } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { attributeUses } from "./definition-sentences.ts";
import {
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import { refusals } from "./refusals.ts";
import { verify, verifyRequirement } from "./verify.ts";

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
    expect(messages(stageEntry, "dependency-cycle")).toHaveLength(1);
  });

  it("unknown-reference", () => {
    expect(
      messages(withRequirement("budget", { assignment: { role: "Nobody" } }), "unknown-reference"),
    ).toEqual(["Budget review refers to Nobody, which does not exist."]);
    expect(
      messages(withRequirement("budget", { dependsOn: ["ghost"] }), "unknown-reference"),
    ).toEqual(["Budget review refers to ghost, which does not exist."]);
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
  });

  it("sod-self-reference", () => {
    expect(
      messages(withRequirement("approval", { distinctFrom: ["approval"] }), "sod-self-reference"),
    ).toEqual(["Approval cannot require a different decider from itself."]);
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
  });

  it("milestone-requires-discretionary", () => {
    const disc = withRequirement("legal", { discretionary: true });
    expect(messages(disc, "milestone-requires-discretionary")).toEqual([
      "The Reviewed milestone requires Legal review, which is only added when needed.",
    ]);
    expect(messages(disc, "mandatory-bypass")).toEqual([]);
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
  });
});

describe("attributeUses", () => {
  it("names the requirements that test an attribute, and the refusal to archive it says where", () => {
    expect(attributeUses(purchaseRequest, "amount")).toEqual(["Legal review"]);
    expect(attributeUses(purchaseRequest, "vendor")).toEqual([]);
    const uses = [{ process: purchaseRequest.name, requirements: ["Legal review"] }];
    expect(refusals.attributeInUse("Amount", uses, ["Purchase request"]).message).toBe(
      "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it there to archive Amount.",
    );
    expect(refusals.attributeInUse("Vendor", [], ["Purchase request"]).message).toBe(
      "The form Purchase request sets Vendor. Remove it there to archive Vendor.",
    );
  });
});
