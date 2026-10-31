import type {
  Applicability,
  ProcessDefinition,
  Requirement,
  RuleTable,
  Test,
  UnaryTests,
} from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { attributeUses } from "./attribute-references.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { findings } from "./findings.ts";
import { check, checkReferences, environment } from "./fixtures/checks.ts";
import {
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import { largeOrNew, vendorRisk, withTable } from "./fixtures/tables.ts";
import { refusals } from "./refusals.ts";
import { memberKey, verify, verifyRequirement } from "./verify.ts";
import { tableRuleFindings } from "./verify-rules.ts";

const messages = (definition: ProcessDefinition, code: string) =>
  verify(definition, references)
    .findings.filter((f) => f.code === code)
    .map((f) => f.message);

const level = (definition: ProcessDefinition, code: string) =>
  verify(definition, references).findings.find((f) => f.code === code)?.level;

const when = (attribute: string, is: Test["is"]): Test => ({ attribute, is });

describe("every reference a definition makes is to something that exists", () => {
  it("says each unknown or archived one, per requirement in its fields' order, then stages, milestones and impact", () => {
    const [documents, budget, ...rest] = purchaseRequest.requirements as Requirement[];
    const [review, ...stages] = purchaseRequest.stages ?? [];
    const [reviewed, ...milestones] = purchaseRequest.milestones;
    const broken: ProcessDefinition = {
      ...purchaseRequest,
      intake: "old-intake",
      impact: { perRequirement: { absent: { onFactChange: "keep" } } },
      requirements: [
        { ...(documents as Requirement), assignment: { members: ["nobody@example.org"] } },
        {
          ...(budget as Requirement),
          dependsOn: ["nowhere"],
          assignment: { role: "Ghost" },
          cites: ["no-policy"],
          requires: { documents: [{ type: "no-type" }], forms: ["no-form", "old-form"] },
          plannableBy: ["Phantom"],
          distinctFrom: ["gone"],
          outcomes: [{ name: "Return", effect: "returns", returns: ["lost"] }],
        },
        ...rest,
      ],
      stages: [
        {
          ...(review as NonNullable<typeof review>),
          requirements: ["documents", "stray"],
          entersWhen: "never",
          completesAt: "nowhen",
        },
        ...stages,
      ],
      milestones: [
        {
          ...(reviewed as NonNullable<typeof reviewed>),
          requires: ["documents", "budget", "legal", "missing"],
        },
        ...milestones,
      ],
    };
    const told = verify(broken, { ...references, archived: ["old-intake", "old-form"] })
      .findings.filter((f) => f.code === "unknown-reference")
      .map((f) => [f.message, f.requirementIds ?? []]);
    const gone = "which does not exist.";
    const archived = "which is archived. Restore it first.";
    expect(told).toEqual([
      [`Purchase request refers to old-intake, ${archived}`, []],
      [`Quote refers to nobody@example.org, ${gone}`, ["documents"]],
      ...["nowhere", "Ghost", "no-policy", "no-type", "no-form"].map((x) => [
        `Budget review refers to ${x}, ${gone}`,
        ["budget"],
      ]),
      [`Budget review refers to old-form, ${archived}`, ["budget"]],
      ...["Phantom", "gone", "lost"].map((x) => [
        `Budget review refers to ${x}, ${gone}`,
        ["budget"],
      ]),
      [`Review refers to stray, ${gone}`, []],
      [`Review refers to never, ${gone}`, []],
      ["The Review stage completes at a milestone that does not exist.", []],
      [`Reviewed refers to missing, ${gone}`, []],
      [`Purchase request refers to absent, ${gone}`, []],
    ]);
  });
});

describe("verify", () => {
  it("flags a version where a final Milestone does not require a mandatory Requirement", () => {
    const bypass = withMilestone("reviewed", { requires: ["documents", "budget"] });
    const report = verify(bypass, references);
    expect(report.blocking).toBe(true);
    expect(messages(bypass, "mandatory-bypass")).toEqual([
      "A case can reach the Approved milestone without Legal review, which is marked as mandatory.",
    ]);
    const strict = withRequirement("legal", { enforcement: "strict" }, bypass);
    expect(messages(strict, "mandatory-bypass")).toEqual([
      "A case can reach the Approved milestone without Legal review, which is marked as strict.",
    ]);
    expect(
      messages(withRequirement("legal", { enforcement: "strict" }), "mandatory-holds"),
    ).toEqual(["Every approved case passes Legal review."]);
  });

  it("warns of a step that opens only once a final milestone has ended the case", () => {
    const late: ProcessDefinition = {
      ...purchaseRequest,
      requirements: [
        ...purchaseRequest.requirements,
        {
          id: "manager",
          name: "Manager approval",
          kind: "approval",
          dependsOn: ["approval"],
          satisfiedBy: { any: true },
          assignment: { role: "Approver" },
        },
      ],
    };
    expect(messages(late, "opens-after-end")).toEqual([
      "Manager approval opens only after the Approved milestone, which ends the case, so it is never asked. Make the Approved milestone require it too.",
    ]);
    expect(level(late, "opens-after-end")).toBe("warning");
    const required = {
      ...late,
      milestones: late.milestones.map((m) =>
        m.id === "approved" ? { ...m, requires: [...m.requires, "manager"] } : m,
      ),
    };
    expect(messages(required, "opens-after-end")).toEqual([]);
  });

  it("passes the purchase request with the ok findings", () => {
    const report = verify(purchaseRequest, references);
    expect(report.blocking).toBe(false);
    expect(report.findings.map((f) => f.code).sort()).toEqual([
      "applicability-explained",
      // Each review and approval kept from its submitter, with no fallback named: no silent default.
      "fallback-missing",
      "fallback-missing",
      "fallback-missing",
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
      "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified.",
    ]);
  });

  describe("who could decide, counted against membership (wave 7, AU-8)", () => {
    const asOf = new Date("2026-10-22T12:00:00Z");
    const counted = (
      byRole: Record<string, string[]>,
      starters: string[],
      definition = purchaseRequest,
    ) => verify(definition, { ...references, roleHolders: { asOf, byRole, starters } }).findings;
    const codes = (found: { code: string }[]) => found.map((f) => f.code).sort();
    const few = (found: { code: string; message: string }[]) =>
      found.filter((f) => f.code === "few-eligible").map((f) => f.message);

    it("warns, dated and saying may, where too few people could decide after separation", () => {
      const found = counted(
        { Requester: ["ana"], Finance: ["sam", "max"], Legal: ["lee"], Approver: ["kim", "ana"] },
        ["ana", "lee"],
      );
      expect(few(found)).toEqual([
        "As of 22 October 2026, 1 person holds Legal in this project, and Legal review needs 1 decision by someone other than the person who submitted the case, so it may be left with no one to decide it. Name who decides then.",
        "As of 22 October 2026, 2 people hold Approver in this project, and Approval needs 1 decision by someone other than the person who submitted the case and the decider of Quote, so it may be left with no one to decide it. Name who decides then.",
      ]);
      // In place of the not verified line and of each fallback-missing; Budget review, staffed
      // today, keeps a standing note that it names no fallback (review S8).
      expect(codes(found)).toEqual([
        "applicability-explained",
        "fallback-unnamed",
        "few-eligible",
        "few-eligible",
        "mandatory-holds",
      ]);
      expect(found.find((f) => f.code === "fallback-unnamed")?.message).toBe(
        "Budget review names no fallback: if no one holds Finance in this project, it may be left with no one to decide it.",
      );
    });

    it("keeps no one apart who could not be the submitter or a partner's decider", () => {
      const found = counted(
        { Requester: ["ana"], Finance: ["sam"], Legal: ["lee"], Approver: ["kim"] },
        ["ana"],
      );
      // No warning, and the standing note that each names no fallback, at level ok.
      expect(codes(found.filter((f) => f.level !== "ok"))).toEqual([]);
      expect(codes(found).filter((c) => c === "fallback-unnamed")).toHaveLength(3);
    });

    it("warns of a role no one holds, with no separation", () => {
      const open = withRequirement("budget", { distinctFromSubmitter: false });
      expect(
        few(counted({ Requester: ["ana"], Legal: ["lee"], Approver: ["kim"] }, [], open)),
      ).toEqual([
        "As of 22 October 2026, no one holds Finance in this project, and Budget review needs 1 decision, so it may be left with no one to decide it.",
      ]);
    });

    it("counts named people as each kept apart, and leaves a requirement with a fallback to it", () => {
      const named = withRequirement("legal", { assignment: { members: ["lee@example.com"] } });
      expect(
        few(counted({ Requester: ["ana"], Finance: ["sam"], Approver: ["kim"] }, ["ana"], named)),
      ).toEqual([
        "As of 22 October 2026, Legal review asks 1 person and needs 1 decision by someone other than the person who submitted the case, so it may be left with no one to decide it. Name who decides then.",
      ]);
      const fallback = withRequirement("legal", { fallback: { role: "Approver" } });
      expect(
        few(
          counted(
            { Requester: ["ana"], Finance: ["sam"], Legal: ["lee"], Approver: ["kim"] },
            ["lee"],
            fallback,
          ),
        ),
      ).toEqual([]);
    });
  });

  it("dependency-cycle", () => {
    const cycle = withRequirement("documents", { dependsOn: ["budget"] });
    expect(messages(cycle, "dependency-cycle")).toEqual([
      "Budget review and Quote each wait for the other.",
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

  it("refuses an App on a review or approval, and more than one decision from it (ADR 0014)", () => {
    const asking = (patch: Partial<Requirement>) =>
      withRequirement("documents", { assignment: { app: "expense-sync" }, ...patch });
    const found = (definition: ProcessDefinition) =>
      verify(definition, references)
        .findings.filter((f) => f.requirementIds?.includes("documents") && f.level === "blocking")
        .map((f) => [f.code, f.message]);
    expect(found(asking({}))).toEqual([]);
    // An access code is the outside participant's alone (wave 7).
    expect(found(asking({ requireAccessCode: true }))).toEqual([
      [
        "access-code-not-party",
        "Quote asks for an access code, which only the people invited for a party enter.",
      ],
    ]);
    // A task an operation completes is OfRecord's own, never authored (wave 7).
    expect(
      verify(withRequirement("documents", { completedBy: { setAccessCode: "dana" } }), references)
        .findings.filter((f) => f.code === "completed-by-authored")
        .map((f) => [f.level, f.message]),
    ).toEqual([
      ["blocking", "Quote is completed by setting an access code, which only OfRecord asks for."],
    ]);
    expect(found(asking({ kind: "approval" }))).toEqual([
      ["non-human-judgement", "Quote is an approval, so it must be decided by a person."],
    ]);
    expect(found(asking({ satisfiedBy: { atLeast: 2 } }))).toEqual([
      ["unsatisfiable", "Quote can never be satisfied: it asks for 2 decisions but names one app."],
    ]);
  });

  it("refuses a Party's people anything but a submission or acknowledgement any one of them settles (2)", () => {
    const refs = {
      ...references,
      attributes: [
        { slug: "party", name: "Subrecipient", type: "record_reference" as const, party: true },
        { slug: "vendor", name: "Vendor", type: "text" as const },
      ],
    };
    const codes = (definition: ProcessDefinition) =>
      verify(definition, refs)
        .findings.filter((f) => f.code.startsWith("party-attribute"))
        .map((f) => [f.code, f.level, f.message]);
    const asking = (patch: Partial<Requirement>) =>
      withRequirement("documents", { assignment: { partyAttribute: "party" }, ...patch });
    expect(codes(asking({}))).toEqual([]);
    expect(codes(asking({ kind: "review" }))).toEqual([
      [
        "party-attribute-judgement",
        "blocking",
        "Quote is a review, so it cannot ask the people invited for Subrecipient.",
      ],
    ]);
    expect(codes(asking({ assignment: { partyAttribute: "vendor" } }))).toEqual([
      [
        "party-attribute-not-party",
        "blocking",
        "Quote asks the people invited for Vendor, but Vendor does not name a party.",
      ],
    ]);
    expect(codes(asking({ satisfiedBy: { atLeast: 2 } }))).toEqual([
      [
        "party-attribute-satisfaction",
        "blocking",
        "Quote asks the people invited for Subrecipient, so one of them must be enough to satisfy it.",
      ],
    ]);
    expect(codes(asking({ requireAccessCode: true }))).toEqual([]);
    expect(codes(asking({ requireSignIn: true }))).toEqual([
      [
        "party-attribute-sign-in",
        "blocking",
        "Quote requires sign-in, which the people invited for Subrecipient never do.",
      ],
    ]);
    const held = (setting: "advise" | "require") =>
      asking({ checks: [check("c", "Signed by an officer", { setting })] });
    expect(codes(held("advise"))).toEqual([]);
    expect(codes(held("require"))).toEqual([
      [
        "party-attribute-held-check",
        "blocking",
        "Quote asks the people invited for Subrecipient, who see no checks, so Signed by an officer may only advise.",
      ],
    ]);
    expect(
      verify(asking({ assignment: { partyAttribute: "nowhere" } }), refs).findings.find(
        (f) => f.code === "unknown-reference",
      )?.message,
    ).toBe("Quote refers to nowhere, which does not exist.");
    const escalated = withRequirement("budget", {
      deadlineHours: 48,
      escalation: { afterHours: 24, to: { partyAttribute: "party" } },
    });
    expect(codes(escalated)).toEqual([
      [
        "party-attribute-escalation",
        "blocking",
        "Budget review escalates to the people invited for Subrecipient, but an escalation asks someone in the organization.",
      ],
    ]);
    const verified = withRequirement("legal", {
      outcomes: [
        {
          name: "Approve with conditions",
          effect: "satisfies_with_condition",
          condition: {
            text: "Name it.",
            owner: { partyAttribute: "party" },
            verifier: { partyAttribute: "party" },
            blocks: { closure: true },
          },
        },
      ],
    });
    expect(codes(verified)).toEqual([
      [
        "party-attribute-verifier",
        "blocking",
        "Approve with conditions on Legal review has the people invited for Subrecipient verify its condition, which someone in the organization must do.",
      ],
    ]);
    expect(definitionSentences(asking({}), refs).requirements.documents).toMatch(
      /^Quote: a submission by the people invited for Subrecipient,/,
    );
  });

  it("duplicate-document-role", () => {
    const twice = withRequirement("documents", {
      requires: { documents: [{ type: "quote" }, { type: "quote" }] },
    });
    expect(messages(twice, "duplicate-document-role")).toEqual([
      "Quote asks for quote twice without telling them apart.",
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
      "Quote asks for signed copy twice without telling them apart.",
    ]);
  });

  it("sod-self-reference", () => {
    expect(
      messages(withRequirement("approval", { distinctFrom: ["approval"] }), "sod-self-reference"),
    ).toEqual(["Approval cannot require a different decider from itself."]);
    // A rule naming only itself or an unknown id has no partner to order or verify.
    for (const distinctFrom of [["approval"], ["ghost"]]) {
      const named = withRequirement("approval", { distinctFrom });
      const lone = {
        ...named,
        requirements: named.requirements.map((r) => ({ ...r, distinctFromSubmitter: undefined })),
      };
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

  it("never-applies", () => {
    const never = withRequirement("legal", {
      appliesWhen: {
        all: [
          when("amount", [{ op: ">=", value: 25000 }]),
          when("amount", [{ op: "<", value: 1000 }]),
        ],
      },
    });
    // Said once, on the step and on the milestone that requires it.
    expect(
      verify(never, references)
        .findings.filter((f) => f.code === "never-applies")
        .map((f) => [f.level, f.requirementIds, f.milestoneIds, f.message]),
    ).toEqual([
      [
        "blocking",
        ["legal"],
        ["reviewed"],
        "Legal review applies when Amount is at least 25,000 and Amount is less than 1,000, which no case can meet, so it never applies.",
      ],
    ]);
    const nullAndValue = withRequirement("legal", {
      appliesWhen: { all: [when("vendor", [null]), when("vendor", ["Acme"])] },
    });
    expect(messages(nullAndValue, "never-applies")).toHaveLength(1);
    const notCovers = withRequirement("legal", {
      appliesWhen: { all: [when("vendor", ["Acme"]), when("vendor", { not: ["Acme"] })] },
    });
    expect(messages(notCovers, "never-applies")).toHaveLength(1);
    // A currency holds nothing below 0.
    const negative = withRequirement("legal", {
      appliesWhen: { all: [when("amount", [{ op: "<", value: -5 }])] },
    });
    expect(messages(negative, "never-applies")).toHaveLength(1);
    expect(messages(purchaseRequest, "never-applies")).toEqual([]);
    // Each is met only by a value beside a literal or between two of them.
    for (const all of [
      [when("amount", [{ op: ">", value: 5 }])],
      [when("amount", [{ op: "<", value: 5 }])],
      [
        when("amount", [{ op: "<", value: 6 }]),
        when("amount", { not: [10] }),
        when("amount", [{ op: ">", value: 5 }]),
      ],
      [when("vendor", "-")],
      [when("vendor", ["Acme"])],
      [when("urgent", { not: [true] })],
    ]) {
      expect(messages(withRequirement("legal", { appliesWhen: { all } }), "never-applies")).toEqual(
        [],
      );
    }
  });

  it("plannable-not-discretionary", () => {
    const named = withRequirement("legal", { plannableBy: ["Requester"] });
    expect(messages(named, "plannable-not-discretionary")).toEqual([
      "Legal review names who may add it, but it is not added only when needed.",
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
      "The Reviewed milestone requires Legal review, which is added only when needed.",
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
      "Quote has a return outcome that returns nothing.",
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
      [requirements, "Two steps share the id budget."],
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

  it("duplicate-id for an id an earlier version gave a different part of its kind", () => {
    const review = (id: string, name: string, role: string): Requirement => ({
      id,
      name,
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role },
    });
    const insurance = review("requirement-2", "Insurance review", "Finance");
    const renamed = { ...insurance, name: "Insurance check" };
    const visit = review("requirement-2", "Site visit", "Legal");
    const [, decision] = purchaseRequest.stages ?? [];
    // An id an object holds by its prototype is no id an earlier version gave.
    const odd = review("constructor", "Odd", "Legal");
    const draftWith = (r: Requirement) => ({
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, r, odd],
    });
    const retiredParts = {
      requirements: { "requirement-2": [insurance, renamed] },
      stages: { decision: [{ ...decision, name: "Sign-off" }] },
      // A milestone's retired id is no requirement's: budget stays free to Budget review.
      milestones: { budget: [{ id: "budget", name: "Budget checked", requires: [] }] },
    };
    const report = verify(draftWith(visit), { ...references, retiredParts });
    expect(report.blocking).toBe(true);
    expect(report.findings.filter((f) => f.code === "duplicate-id")).toEqual([
      findings.retiredId(visit, "requirement", "Insurance check"),
      findings.retiredId({ id: "decision", name: "Decision" }, "stage", "Sign-off"),
    ]);
    expect(report.findings.find((f) => f.code === "duplicate-id")?.message).toBe(
      "Site visit takes the id requirement-2, which an earlier version gave Insurance check.",
    );
    // The finding points at the requirement, so the report opens its card.
    expect(report.findings.find((f) => f.code === "duplicate-id")?.requirementIds).toEqual([
      "requirement-2",
    ]);
    // A part exactly as any earlier version held it is restored, its keys in any order.
    const onRequirement = (r: Requirement) =>
      verify(draftWith(r), { ...references, retiredParts })
        .findings.filter((f) => f.code === "duplicate-id" && f.message.includes("requirement-2"))
        .map((f) => f.message);
    const { id, ...rest } = insurance;
    expect(onRequirement({ ...rest, id })).toEqual([]);
    expect(onRequirement(renamed)).toEqual([]);
    expect(onRequirement({ ...renamed, assignment: { role: "Legal" } })).toEqual([
      "Insurance check takes the id requirement-2, which an earlier version gave a different step.",
    ]);
    // A Process with no earlier version retires no id.
    expect(messages(draftWith(visit), "duplicate-id")).toEqual([]);
  });

  it("reads a dependency named twice as one", () => {
    const twice = withRequirement("budget", { dependsOn: ["documents", "documents"] });
    expect(verify(twice, references).blocking).toBe(false);
    expect(definitionSentences(twice, references).requirements.budget).toBe(
      "Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due within 72 hours.",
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
          appliesWhen: { all: [when("vendor", [{ op: ">", value: 1 }])] },
        }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Vendor with a number, which it is not."]);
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
          appliesWhen: { all: [when("vendor", ["Acme", { op: ">", value: 2 }])] },
        }),
        "test-type-mismatch",
      ),
    ).toEqual(["Legal review compares Vendor with a number, which it is not."]);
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
      "Legal review applies when Category is services or works, Urgent is no or not set, and Vendor is set.",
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
      ["warning", "fallback-missing"],
      ["warning", "fallback-missing"],
      ["warning", "fallback-missing"],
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
      "Security review has no deadline, so it can wait forever.",
      "Security review could be decided by the person who submitted the case.",
    ]);
    const finance = verifyRequirement(
      {
        id: "security",
        name: "Security review",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Finance" },
        distinctFromSubmitter: true,
        fallback: { role: "Approver" },
        deadlineBusinessDays: 3,
      },
      purchaseRequest,
      { ...references, roles: references.roles.filter((x) => x !== "Legal") },
    );
    expect(finance.findings).toEqual([]);
    // A requirement already in the version replaces it, and what the rest gets wrong is not its own.
    const budget = purchaseRequest.requirements.find((r) => r.id === "budget") as Requirement;
    expect(
      verifyRequirement(
        { ...budget, name: "Budget check", fallback: { role: "Approver" } },
        { ...purchaseRequest, intake: "nope" },
        references,
      ).findings,
    ).toEqual([]);
  });

  it("verifies one Requirement added inline as a saved definition, its own findings kept", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 1000 }] }] },
      distinctFromSubmitter: true,
      distinctFrom: ["budget"],
      fallback: { role: "Approver" },
      deadlineBusinessDays: 1,
    };
    const reminded = {
      ...purchaseRequest,
      reminders: { firstAfterDays: 2, everyDays: 1, warnBeforeDays: 0 },
    };
    expect(
      verifyRequirement(security, reminded, references).findings.map((f) => [f.level, f.code]),
    ).toEqual([
      ["warning", "reminder-after-deadline"],
      ["warning", "sod-unordered"],
      ["ok", "applicability-explained"],
    ]);
    // Every final milestone waits for it, as the case holds it, so a mandatory one is not bypassed.
    const { appliesWhen: _, ...always } = security;
    const mandatory: Requirement = { ...always, enforcement: "mandatory" };
    expect(
      verifyRequirement(mandatory, purchaseRequest, references).findings.map((f) => f.code),
    ).not.toContain("mandatory-bypass");
  });

  it("verifies an inline Requirement's Checks against the intake form, which the case keeps", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      checks: [
        check("nope", "Security check", { reads: [{ field: "nope" }] }),
        check("units", "Units check", { reads: [{ field: "units" }] }),
      ],
    };
    const report = verifyRequirement(
      security,
      purchaseRequest,
      checkReferences(environment()),
    ).findings;
    expect(
      report.filter((f) => f.code === "check-unknown-input").map((f) => [f.level, f.message]),
    ).toEqual([
      ["blocking", "Security check reads nope, which Purchase request form does not have."],
    ]);
    expect(report.filter((f) => f.code === "check-reads").map((f) => f.message)).toContain(
      "Units check sends Units to the model this deployment uses.",
    );
  });

  it("does not warn that a final Milestone waits for a step added only when needed", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      discretionary: true,
      plannableBy: ["Requester"],
    };
    expect(
      verifyRequirement(security, purchaseRequest, references).findings.map((f) => f.code),
    ).not.toContain("milestone-requires-discretionary");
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
    const uses = [{ process: purchaseRequest.name, parts: ["Legal review"] }];
    expect(refusals.attributeInUse("Amount", uses, ["Purchase request"]).message).toBe(
      "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it there to archive Amount.",
    );
    expect(refusals.attributeInUse("Vendor", [], ["Purchase request"]).message).toBe(
      "The form Purchase request sets Vendor. Remove it there to archive Vendor.",
    );
  });

  // Every place verification looks an attribute up, and nothing else, is a use: archiving one
  // used nowhere changes no finding, and archiving one used anywhere makes the definition blocking.
  const party = (slug: string, name: string) =>
    ({ slug, name, type: "record_reference", party: true }) as const;
  const named = {
    ...references,
    attributes: [
      ...references.attributes,
      party("supplier", "Supplier"),
      party("contact", "Contact"),
      party("signer", "Signer"),
      party("backup", "Backup"),
      party("deputy", "Deputy"),
      { slug: "opened", name: "Opened", type: "date" as const },
      { slug: "starts", name: "Starts", type: "date" as const },
      { slug: "region", name: "Region", type: "text" as const },
      { slug: "cap", name: "Cap", type: "currency" as const },
      { slug: "ceiling", name: "Ceiling", type: "currency" as const },
    ],
  };
  const condition = (owner: string, verifier: string) => ({
    name: "Approve with conditions",
    effect: "satisfies_with_condition" as const,
    condition: {
      text: "Name it.",
      owner: { partyAttribute: owner },
      verifier: { partyAttribute: verifier },
      blocks: { closure: true as const },
      escalation: { afterHours: 24, to: { partyAttribute: "deputy" } },
    },
  });
  const quoted = check("quoted", "Quoted total", {
    answer: { type: "value", of: "amount", compare: { op: "<=", with: { fact: "ceiling" } } },
  });
  const asking = withRequirement("documents", { assignment: { partyAttribute: "supplier" } });
  const everywhere: ProcessDefinition = {
    ...asking,
    requirements: [
      ...asking.requirements,
      {
        id: "terms",
        name: "Terms",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { role: "Legal" },
        appliesWhen: { all: [{ table: "tier", is: ["high"] }, when("urgent", [true])] },
        deadlineFrom: { fact: "opened", days: 30 },
        opensFrom: { fact: "starts", days: 3 },
        escalation: { afterHours: 24, to: { partyAttribute: "backup" } },
        outcomes: [{ name: "Done", effect: "satisfies" }, condition("contact", "signer")],
        checks: [check("cap", "Within cap", { reads: [{ fact: "cap" }] })],
      },
    ],
    tables: [
      {
        id: "tier",
        name: "Spend tier",
        inputs: [{ attribute: "region" }],
        output: { name: "Tier", otherwise: "standard" },
        rules: [{ when: [["North"]], result: "high" }],
      },
    ],
    documentTypes: [{ type: "quote", checks: [quoted] }],
  };

  it("is every attribute verification looks up, by the part to change", () => {
    const uses = Object.fromEntries(
      named.attributes.map((a) => [a.slug, attributeUses(everywhere, a.slug)]),
    );
    expect(uses).toEqual({
      item: [],
      amount: ["Legal review"],
      vendor: [],
      urgent: ["Terms"],
      category: [],
      supplier: ["Quote"],
      contact: ["Terms"],
      signer: ["Terms"],
      backup: ["Terms"],
      deputy: ["Terms"],
      opened: ["Terms"],
      starts: ["Terms"],
      region: ["the rule table Spend tier"],
      cap: ["the check Within cap"],
      ceiling: ["the check Quoted total"],
    });
    const blocking = (archived: string) => {
      const before = new Set(verify(everywhere, named).findings.map((f) => f.message));
      const refs = { ...named, attributes: named.attributes.filter((a) => a.slug !== archived) };
      return verify(everywhere, refs).findings.filter(
        (f) => f.level === "blocking" && !before.has(f.message),
      );
    };
    for (const [slug, parts] of Object.entries(uses))
      expect(blocking(slug).length > 0, slug).toBe(parts.length > 0);
    // An escalation to a Party is refused anyway; one that does not exist is said so too.
    expect(blocking("backup").map((f) => f.message)).toContain(
      "Terms refers to backup, which does not exist.",
    );
    expect(blocking("region").map((f) => f.message)).toEqual([
      "Spend tier refers to region, which does not exist.",
    ]);
    // An opening day's fact is held as a deadline's is, and archiving it is refused.
    expect(blocking("starts").map((f) => f.message)).toEqual([
      "Terms refers to starts, which does not exist.",
    ]);
  });

  it("holds a condition's parties on an outcome that never sets it, which verification refuses", () => {
    // Stricter than a warning alone: an outcome that cannot create its condition still names it.
    const unused = withRequirement("budget", {
      outcomes: [
        {
          name: "Approve",
          effect: "satisfies",
          condition: condition("contact", "signer").condition,
        },
      ],
    });
    expect(attributeUses(unused, "contact")).toEqual(["Budget review"]);
    const refs = { ...named, attributes: named.attributes.filter((a) => a.slug !== "contact") };
    const report = verify(unused, refs);
    expect(messages(unused, "condition-unused").length).toBeGreaterThan(0);
    expect(report.blocking).toBe(true);
    expect(
      report.findings.filter((f) => f.code === "unknown-reference").map((f) => f.message),
    ).toEqual(["Budget review refers to contact, which does not exist."]);
  });

  it("names each part once, requirements, then rule tables, then checks", () => {
    const d = withRequirement("budget", {
      appliesWhen: { all: [when("cap", [{ op: ">", value: 0 }])] },
      deadlineFrom: { fact: "cap", days: 1 },
      checks: [check("cap", "Within cap", { reads: [{ fact: "cap" }, { fact: "cap" }] })],
    });
    const twice = { ...d, tables: [{ ...vendorRisk, inputs: [{ attribute: "cap" }] }] };
    const parts = attributeUses(twice, "cap");
    expect(parts).toEqual(["Budget review", "the rule table Vendor risk", "the check Within cap"]);
    expect(refusals.attributeInUse("Cap", [{ process: d.name, parts }], []).message).toBe(
      "Purchase request uses Cap in Budget review, the rule table Vendor risk, and the check Within cap. Remove it there to archive Cap.",
    );
  });
});

describe("applicability composition, ranges, dates, and rule tables", () => {
  const refs = {
    ...references,
    attributes: [
      ...references.attributes,
      { slug: "start", name: "Start date", type: "date" as const },
      { slug: "seen", name: "Seen at", type: "timestamp" as const },
      { slug: "tags", name: "Tags", type: "multi_select" as const, multiValue: true },
      { slug: "score", name: "Score", type: "rating" as const },
      { slug: "n", name: "N", type: "number" as const },
      { slug: "m", name: "M", type: "number" as const },
    ],
  };
  const found = (definition: ProcessDefinition, code: string) =>
    verify(definition, refs)
      .findings.filter((f) => f.code === code)
      .map((f) => [f.level, f.message]);
  const applying = (appliesWhen: Applicability) => withRequirement("legal", { appliesWhen });
  const day = { date: "2026-05-01" };

  it("unknown-reference reaches a table, its inputs, and its policies", () => {
    expect(found(withTable({}, { table: "tiers", is: ["high"] }), "unknown-reference")).toEqual([
      ["blocking", "Legal review refers to tiers, which does not exist."],
    ]);
    const missing = withTable({
      inputs: [{ attribute: "amount" }, { attribute: "region" }],
      cites: ["procurement-policy", "risk-policy"],
    });
    expect(found(missing, "unknown-reference")).toEqual([
      ["blocking", "Vendor risk refers to risk-policy, which does not exist."],
      ["blocking", "Vendor risk refers to region, which does not exist."],
    ]);
    expect(
      found(
        applying({ any: [largeOrNew, { not: { all: [{ attribute: "x", is: "-" }] } }] }),
        "unknown-reference",
      ),
    ).toEqual([["blocking", "Legal review refers to x, which does not exist."]]);
    expect(verify(withTable(), refs).blocking).toBe(false);
  });

  it("test-type-mismatch for dates and ranges, in tests and in a table's rules", () => {
    expect(
      found(applying({ all: [{ attribute: "amount", is: [day] }] }), "test-type-mismatch"),
    ).toEqual([["blocking", "Legal review compares Amount with a date, which it is not."]]);
    expect(
      found(
        applying({ any: [{ all: [{ attribute: "vendor", is: [{ from: 1, to: 2 }] }] }] }),
        "test-type-mismatch",
      ),
    ).toEqual([["blocking", "Legal review compares Vendor with a number, which it is not."]]);
    expect(
      found(applying({ all: [{ attribute: "start", is: [5] }] }), "test-type-mismatch"),
    ).toEqual([["blocking", "Legal review compares Start date with a number, which it is not."]]);
    expect(
      found(applying({ all: [{ attribute: "vendor", is: [day] }] }), "test-type-mismatch"),
    ).toEqual([["blocking", "Legal review compares Vendor with a date, which it is not."]]);
    // A table test's values are of a type the table gives, its results and otherwise.
    const tested = (is: UnaryTests) =>
      found(withTable({}, { table: "risk", is }), "test-type-mismatch");
    for (const is of [[5], [{ op: ">", value: 1 }]] as UnaryTests[])
      expect(tested(is)).toEqual([
        ["blocking", "Legal review compares Vendor risk with a number, which it is not."],
      ]);
    for (const is of [["standard", null], "-"] as UnaryTests[]) expect(tested(is)).toEqual([]);
    const cells = withTable({
      rules: [
        ...vendorRisk.rules,
        { when: [[day], [{ op: ">", value: 1 }]], result: "low" },
      ] as RuleTable["rules"],
    });
    expect(found(cells, "test-type-mismatch")).toEqual([
      ["blocking", "Vendor risk compares Amount with a date, which it is not."],
      ["blocking", "Vendor risk compares Vendor with a number, which it is not."],
    ]);
    const declared = withTable({
      inputs: [{ attribute: "amount", values: ["big"] }, { attribute: "vendor" }],
    });
    expect(found(declared, "test-type-mismatch")).toEqual([
      ["blocking", "Vendor risk compares Amount with text, which it is not."],
    ]);
    // A day fits a date or a timestamp, ordered or in a range, and a number range fits a number.
    for (const t of [
      { attribute: "start", is: [day, { op: "<=", value: day }] },
      { attribute: "seen", is: [{ from: day, to: { date: "2026-06-01" }, open: ["to"] }] },
      { attribute: "amount", is: [{ from: 0, to: 25000 }] },
    ] as Test[])
      expect(found(applying({ all: [t] }), "test-type-mismatch")).toEqual([]);
  });

  it("applicability-explained says composed applicability, ranges, dates, and tables", () => {
    expect(found(applying(largeOrNew), "applicability-explained")).toEqual([
      [
        "ok",
        "Legal review applies when Amount is at least 25,000 or Vendor is new, under Procurement policy.",
      ],
    ]);
    const composed = applying({
      not: {
        any: [
          {
            all: [
              {
                attribute: "start",
                is: [{ from: day, to: { date: "2026-05-31" }, open: ["from"] }],
              },
            ],
          },
          {
            all: [
              { attribute: "vendor", is: "-" },
              { attribute: "urgent", is: [null] },
            ],
          },
        ],
      },
    });
    expect(found(composed, "applicability-explained")).toEqual([
      [
        "ok",
        "Legal review applies when Start date is not from 2 May 2026 to 31 May 2026 and either Vendor is not set or Urgent is set, under Procurement policy.",
      ],
    ]);
    expect(found(withTable(), "applicability-explained")).toEqual([
      ["ok", "Legal review applies when Vendor risk is high, under Procurement policy."],
    ]);
  });

  it("duplicate-id reaches tables", () => {
    const twice = { ...withTable(), tables: [vendorRisk, { ...vendorRisk, name: "Other risk" }] };
    expect(found(twice, "duplicate-id")).toEqual([["blocking", "Two tables share the id risk."]]);
  });

  it("never-applies reads an any by its parts and a date test by its days", () => {
    const never = {
      all: [
        { attribute: "amount", is: [1] },
        { attribute: "amount", is: [2] },
      ],
    };
    expect(found(applying({ any: [never, never] }), "never-applies")).toEqual([
      [
        "blocking",
        "Legal review applies when both Amount is 1 and Amount is 2, or both Amount is 1 and Amount is 2, which no case can meet, so it never applies.",
      ],
    ]);
    for (const a of [
      { any: [never, largeOrNew] },
      { not: never },
      { table: "risk", is: ["high"] },
      {
        all: [
          { attribute: "start", is: [{ op: ">", value: day }] },
          { attribute: "start", is: [{ op: "<", value: { date: "2026-05-03" } }] },
        ],
      },
      { all: [{ attribute: "start", is: [{ op: "<", value: day }] }] },
    ] as Applicability[])
      expect(found({ ...applying(a), tables: [vendorRisk] }, "never-applies")).toEqual([]);
    const adjacent = {
      all: [
        {
          attribute: "start",
          is: [{ from: day, to: { date: "2026-05-02" }, open: ["from", "to"] }],
        },
      ],
    };
    expect(found(applying(adjacent as Applicability), "never-applies")).toHaveLength(1);
  });

  it("names the table, not the requirements that test it, for an attribute the table reads", () => {
    expect(attributeUses(withTable(), "vendor")).toEqual(["the rule table Vendor risk"]);
    expect(attributeUses(applying(largeOrNew), "vendor")).toEqual(["Legal review"]);
    expect(attributeUses(withTable(), "urgent")).toEqual([]);
  });

  it("a unique table with two matching rules is refused at save", () => {
    const rules = (attribute: string, hit: RuleTable["hit"], when: UnaryTests[][]) =>
      verify(
        withTable({
          inputs: [{ attribute }],
          hit,
          rules: when.map((w) => ({ when: w, result: "high" })),
        }),
        refs,
      )
        .findings.filter((f) => f.code.startsWith("rule-"))
        .map((f) => f.message);
    expect(found(withTable({ hit: "unique" }), "rule-overlap")).toEqual([
      ["blocking", "In Vendor risk, rules 1 and 2 can both apply to the same case."],
      ["blocking", "In Vendor risk, rules 1 and 3 can both apply to the same case."],
    ]);
    expect(found(withTable({ hit: "any" }), "rule-conflict")).toEqual([
      [
        "blocking",
        "In Vendor risk, rules 1 and 3 can apply to the same case with different results.",
      ],
    ]);
    expect(found(withTable({ hit: "any" }), "rule-overlap")).toEqual([]);
    expect(found(withTable(), "rule-overlap")).toEqual([]);
    // Ranges meet only where both include the bound, days too; `-` meets anything, not set included.
    expect(
      rules("amount", "unique", [[[{ from: 0, to: 10, open: ["to"] }]], [[{ from: 10, to: 20 }]]]),
    ).toEqual([]);
    expect(
      rules("amount", "unique", [[[{ from: 0, to: 10 }]], [[{ from: 10, to: 20 }]]]),
    ).toHaveLength(1);
    expect(
      rules("start", undefined, [
        [[{ op: "<", value: day }]],
        [[{ op: ">=", value: day }]],
        [[{ op: "<=", value: day }]],
      ]),
    ).toEqual([
      "In Vendor risk, rules 1 and 3 can both apply to the same case.",
      "In Vendor risk, rules 2 and 3 can both apply to the same case.",
    ]);
    expect(rules("vendor", "unique", [["-"], [[null]]])).toHaveLength(1);
    // Two values of one input that holds several can meet two rules.
    expect(rules("vendor", "unique", [[["a"]], [["b"]]])).toEqual([]);
    expect(rules("tags", "unique", [[["a"]], [["b"]]])).toHaveLength(1);
  });

  it("a rule no input reaches under first is refused at save", () => {
    const third: Partial<RuleTable> = {
      inputs: [{ attribute: "amount" }],
      rules: [
        { when: [[{ op: ">=", value: 50000 }]], result: "high" },
        { when: [[{ op: "<", value: 50000 }]], result: "low" },
        { when: [[{ op: ">=", value: 100000 }]], result: "high" },
      ],
    };
    const shadowed = withTable(third);
    expect(found(shadowed, "rule-unreachable")).toEqual([
      [
        "blocking",
        "In Vendor risk, rule 3 never applies, because earlier rules apply to every case it matches.",
      ],
    ]);
    expect(verify(shadowed, refs).blocking).toBe(true);
    // Only `first` reads its rules in order; every rule of the fixture is reached.
    expect(found(withTable(), "rule-unreachable")).toEqual([]);
    expect(found(withTable({ ...third, hit: "any" }), "rule-unreachable")).toEqual([]);
    // A `-` and a `not` take a case whose input is not set too; a rule reached only so is reached.
    const vendor = (when: UnaryTests[]) =>
      withTable({
        inputs: [{ attribute: "vendor" }],
        rules: when.map((w) => ({ when: [w], result: "low" })),
      });
    expect(found(vendor(["-", [null]]), "rule-unreachable")).toHaveLength(1);
    expect(found(vendor([["new"], "-"]), "rule-unreachable")).toEqual([]);
    expect(found(vendor([["new"], [null]]), "rule-unreachable")).toEqual([]);
    expect(found(vendor([["new"], { not: ["new"] }, [null]]), "rule-unreachable")).toHaveLength(1);
    // A list holding a, b, and c fails the three `not` rules and reaches the fourth; with `not` in
    // two rules of an input that holds several, the check is left alone, and with one, it is made.
    const tags = (when: UnaryTests[]) =>
      found(
        withTable({
          inputs: [{ attribute: "tags" }],
          rules: when.map((w) => ({ when: [w], result: "low" })),
        }),
        "rule-unreachable",
      );
    expect(tags([{ not: ["a"] }, { not: ["b"] }, { not: ["c"] }, "-"])).toEqual([]);
    expect(tags([{ not: ["a"] }, ["b"], ["b"], "-"])).toHaveLength(1);
    // No list tried holds a, b, and c without d or e, so a fourth `not` rule is left alone.
    expect(tags([{ not: ["a"] }, { not: ["b"] }, { not: ["c"] }, { not: ["d", "e"] }])).toEqual([]);
    // A list without x or y holding a and b reaches the fourth rule.
    expect(tags([["x"], ["y"], { not: ["a"] }, ["b"]])).toEqual([]);
    const reads = (inputs: string[], when: UnaryTests[][]) =>
      found(
        withTable({
          inputs: inputs.map((attribute) => ({ attribute })),
          rules: when.map((w) => ({ when: w, result: "low" })),
        }),
        "rule-unreachable",
      );
    expect(
      reads(
        ["tags", "amount"],
        [
          [["a"], "-"],
          [["a"], "-"],
        ],
      ),
    ).toHaveLength(1);
    expect(
      reads(
        ["tags", "tags", "tags"],
        [
          [["x"], "-", "-"],
          [["y"], "-", "-"],
          [["b"], ["c"], ["d"]],
        ],
      ),
    ).toEqual([]);
    expect(reads(["vendor"], [[{ not: ["a"] }], [{ not: ["b"] }], [[null]]])).toHaveLength(1);
    // All three values in one list make an applicability over them apply.
    const all = { all: ["a", "b", "c"].map((v) => when("tags", [v])) };
    expect(found(applying(all), "never-applies")).toEqual([]);
    const allButD = { all: [...all.all, { not: { all: [when("tags", ["d"])] } }] };
    expect(found(applying(allButD), "never-applies")).toEqual([]);
    // A rating holds whole numbers, 2 and 3 between 1 and 4.
    const score = withTable({
      inputs: [{ attribute: "score" }],
      rules: [[1], [4], [{ from: 1, to: 4, open: ["from" as const, "to" as const] }]].map((w) => ({
        when: [w],
        result: "low",
      })),
    });
    expect(found(score, "rule-unreachable")).toEqual([]);
    // One Attribute read by two inputs holds one value for both, so N is 5 reaches rule 3 through
    // the stretch above 3, whose rules left are the stretch below 3's.
    const twice = withTable({
      inputs: [{ attribute: "n" }, { attribute: "n" }],
      rules: [
        { when: [[3], "-"], result: "a" },
        { when: ["-", [1]], result: "b" },
        { when: ["-", [5]], result: "c" },
      ],
    });
    expect(found(twice, "rule-unreachable")).toEqual([]);
  });

  it("a table's walk stops at its limit and refuses nothing past it", () => {
    // Walking a table to the real limit of 100,000 values takes a fifth of a second, so the stop is
    // proved at smaller limits passed in, on tables each walk of which takes milliseconds.
    const slugs = ["x0", "x1", "x2", "x3", "x4", "x5"];
    const wide = {
      ...refs,
      attributes: [
        ...refs.attributes,
        ...slugs.map((slug) => ({ slug, name: slug, type: "number" as const })),
      ],
    };
    const inputs = slugs.map((attribute) => ({ attribute }));
    const otherwise = { when: slugs.map((): UnaryTests => "-"), result: "low" };
    // Each rule tests one of the first five inputs against its own bound and the last by equality.
    const rules = (count: number) =>
      Array.from({ length: count }, (_, r) => ({
        when: slugs.map((_, j): UnaryTests => {
          if (j === 5) return [r];
          return j === r % 5 ? [{ op: ">=", value: r * 10 }] : "-";
        }),
        result: "high",
      }));
    // Rule 11 repeats rule 1, so the walk refuses it once it finishes, and refuses nothing when it
    // stops at its limit first.
    const ten = rules(10);
    const shadowed: RuleTable = {
      ...vendorRisk,
      hit: "first",
      output: { name: "Risk" },
      inputs,
      rules: [...ten, ten[0] as RuleTable["rules"][number], otherwise],
    };
    const unreachable = (limit?: number) =>
      tableRuleFindings(shadowed, wide, limit).filter((f) => f.code === "rule-unreachable");
    expect(unreachable()).toEqual([findings.ruleUnreachable(shadowed.name, 11)]);
    expect(unreachable(1000)).toEqual([]);
    // Fifty rules leave more than ten gaps; a walk stopped early names only those it found.
    const gapped: RuleTable = { ...shadowed, hit: "unique", rules: rules(50) };
    const gaps = (limit?: number) =>
      tableRuleFindings(gapped, wide, limit).filter((f) => f.code === "rule-gap").length;
    expect(gaps()).toBe(10);
    expect(gaps(200)).toBeGreaterThan(0);
    expect(gaps(200)).toBeLessThan(10);
    const report = verify(withTable(gapped), wide);
    expect(report.blocking).toBe(false);
    expect(report.findings.filter((f) => f.code === "rule-gap")).toHaveLength(10);
    // Every rule tests every input against bounds that rise, so rule 1 takes every case of the
    // rules after it. Six inputs of twenty bounds each are far more combinations than the limit,
    // so the walk finds this within it only by taking branches that leave the same rules once.
    const rising = Array.from({ length: 20 }, (_, r) => ({
      when: slugs.map((_, j): UnaryTests => [{ op: ">=", value: (r + 1) * 10 + j }]),
      result: "high",
    }));
    const covered = withTable({ inputs, output: { name: "Risk" }, rules: [...rising, otherwise] });
    expect(
      verify(covered, wide).findings.filter((f) => f.code === "rule-unreachable"),
    ).toHaveLength(19);
  });

  it("a gap is named with its first combinations", () => {
    const gaps = (patch: Partial<RuleTable>) =>
      found(withTable({ output: { name: "Risk" }, hit: "unique", ...patch }), "rule-gap");
    const amount = { attribute: "amount", values: [{ op: ">=" as const, value: 0 }] };
    const between: Partial<RuleTable> = {
      inputs: [amount, { attribute: "vendor", values: ["new", "known"] }],
      rules: [
        { when: [[{ from: 0, to: 25000 }], "-"], result: "low" },
        { when: [[{ op: ">=", value: 50000 }], ["new"]], result: "high" },
        { when: [[{ op: ">=", value: 50000 }], ["known"]], result: "low" },
      ],
    };
    // No rule matches between 25,000 and 50,000 whatever the vendor, so the gap names Amount alone.
    expect(gaps(between)).toEqual([
      [
        "warning",
        "In Vendor risk, no rule applies when Amount is from 25,000 (not included) to 50,000 (not included).",
      ],
    ]);
    // A currency holds nothing below 0, so a rule from 0 leaves no gap beneath it.
    expect(
      gaps({
        inputs: [{ attribute: "amount" }],
        rules: [
          { when: [[{ op: ">=", value: 25000 }]], result: "high" },
          { when: [[{ from: 0, to: 10000, open: ["to"] }]], result: "low" },
        ],
      }).map(([, message]) => message),
    ).toEqual([
      "In Vendor risk, no rule applies when Amount is from 10,000 to 25,000 (not included).",
    ]);
    const onlyNew = { ...between, rules: (between.rules ?? []).slice(0, 2) };
    // Neighbouring stretches that leave the same rules are one gap.
    expect(gaps(onlyNew).map(([, message]) => message)).toEqual([
      "In Vendor risk, no rule applies when Amount is from 25,000 (not included) to 50,000 (not included).",
      "In Vendor risk, no rule applies when Amount is at least 50,000 and Vendor is known.",
    ]);
    const nm = gaps({
      inputs: [{ attribute: "n" }, { attribute: "m" }],
      rules: [
        { when: [[{ op: "<", value: 10 }], [{ op: "<", value: 30 }]], result: "high" },
        { when: [[{ op: ">=", value: 20 }], [{ op: ">=", value: 30 }]], result: "high" },
      ],
    });
    expect(nm.map(([, message]) => message)).toEqual([
      "In Vendor risk, no rule applies when N is less than 10 and M is at least 30.",
      "In Vendor risk, no rule applies when N is from 10 to 20 (not included).",
      "In Vendor risk, no rule applies when N is at least 20 and M is less than 30.",
    ]);
    // An input any value of which leaves the gap is left out of it.
    expect(
      gaps({
        inputs: [{ attribute: "amount" }, { attribute: "vendor", values: ["new", "known"] }],
        rules: [{ when: ["-", ["new"]], result: "low" }],
      }),
    ).toEqual([["warning", "In Vendor risk, no rule applies when Vendor is known."]]);
    expect(
      verify(withTable({ ...between, output: { name: "Risk" }, hit: "unique" }), refs).blocking,
    ).toBe(false);
    // `otherwise` answers a gap, and a text input that declares no values is not checked.
    expect(gaps({ ...between, output: { name: "Risk", otherwise: "standard" } })).toEqual([]);
    expect(gaps({ ...between, inputs: [amount, { attribute: "vendor" }] })).toEqual([]);
    const one = (
      attribute: string,
      values: UnaryTests[],
      declared?: RuleTable["inputs"][number]["values"],
    ) =>
      gaps({
        inputs: [{ attribute, ...(declared ? { values: declared } : {}) }],
        rules: values.map((v) => ({ when: [v], result: "low" })),
      }).map(([, message]) => message);
    expect(one("category", [["goods"], ["services"]], ["goods", "services", "works"])).toEqual([
      "In Vendor risk, no rule applies when Category is works.",
    ]);
    expect(one("urgent", [[true]])).toEqual(["In Vendor risk, no rule applies when Urgent is no."]);
    expect(one("urgent", [[false]])).toEqual([
      "In Vendor risk, no rule applies when Urgent is yes.",
    ]);
    // Rules written high to low leave the same stretches; a rating has none between whole numbers.
    expect(one("n", [[3], [1], [2]]).slice(2)).toEqual([
      "In Vendor risk, no rule applies when N is from 2 (not included) to 3 (not included).",
      "In Vendor risk, no rule applies when N is more than 3.",
    ]);
    expect(
      one(
        "score",
        [1, 2, 3, 4, 5].map((v) => [v]),
        [{ from: 1, to: 5 }],
      ),
    ).toEqual([]);
    expect(one("score", [[1]])).toEqual([
      "In Vendor risk, no rule applies when Score is less than 1.",
      "In Vendor risk, no rule applies when Score is more than 1.",
    ]);
    expect(one("n", [[{ op: ">", value: 10 }]])).toEqual([
      "In Vendor risk, no rule applies when N is at most 10.",
    ]);
    expect(one("n", [[{ op: "<", value: 100 }], [{ op: ">", value: 100 }]])).toEqual([
      "In Vendor risk, no rule applies when N is 100.",
    ]);
    expect(
      one("start", [[{ op: ">=", value: { date: "2026-05-05" } }], [{ op: "<=", value: day }]]),
    ).toEqual([
      "In Vendor risk, no rule applies when Start date is from 2 May 2026 to 4 May 2026.",
    ]);
    expect(gaps({ ...between, inputs: [amount, { attribute: "region" }] })).toEqual([]);
    expect(
      one("start", [[{ op: "<=", value: day }], [{ op: ">=", value: { date: "2026-05-03" } }]]),
    ).toEqual(["In Vendor risk, no rule applies when Start date is 2 May 2026."]);
    expect(
      one("start", [[{ op: "<=", value: day }], [{ op: ">=", value: { date: "2026-05-05" } }]]),
    ).toEqual([
      "In Vendor risk, no rule applies when Start date is from 2 May 2026 to 4 May 2026.",
    ]);
    // Twelve values leave thirteen stretches between and beyond them; the first ten are named.
    const twelve = one(
      "amount",
      Array.from({ length: 12 }, (_, i) => [i + 1]),
    );
    expect(twelve).toHaveLength(10);
    expect(twelve.slice(0, 2)).toEqual([
      "In Vendor risk, no rule applies when Amount is less than 1.",
      "In Vendor risk, no rule applies when Amount is from 1 (not included) to 2 (not included).",
    ]);
  });

  it("never-applies evaluates not and a table test", () => {
    const large: Applicability = { all: [when("amount", [{ op: ">=", value: 25000 }])] };
    const cases: [Applicability, number][] = [
      [{ table: "risk", is: ["extreme"] }, 1],
      [
        {
          all: [
            large,
            { not: { all: [{ attribute: "amount", is: [{ op: ">=", value: 10000 }] }] } },
          ],
        },
        1,
      ],
      [{ all: [{ table: "risk", is: ["high"] }, { not: large }] }, 1],
      [
        {
          all: [
            { table: "risk", is: ["high"] },
            { not: { all: [{ attribute: "vendor", is: ["new"] }] } },
          ],
        },
        0,
      ],
      [{ not: { table: "risk", is: ["low", "high", "standard"] } }, 1],
    ];
    // Past 100,000 combinations a Requirement is taken to apply: four inputs of 26 values each.
    const wide = (inputs: string[]) =>
      withTable(
        {
          inputs: inputs.map((attribute) => ({ attribute })),
          rules: Array.from({ length: 25 }, (_, i) => ({
            when: inputs.map(() => [{ op: ">=" as const, value: i }]),
            result: "high",
          })),
        },
        { table: "risk", is: ["extreme"] },
      );
    const numbers = ["w", "x", "y", "z"].map((slug) => ({
      slug,
      name: slug,
      type: "number" as const,
    }));
    const counted = (d: ProcessDefinition) =>
      verify(d, { ...refs, attributes: [...refs.attributes, ...numbers] }).findings.filter(
        (f) => f.code === "never-applies",
      );
    expect(counted(wide(["w", "x", "y"]))).toHaveLength(1);
    expect(counted(wide(["w", "x", "y", "z"]))).toEqual([]);
    for (const [a, n] of cases)
      expect(found({ ...applying(a), tables: [vendorRisk] }, "never-applies")).toHaveLength(n);
  });
});

describe("verify, on steps a case skips or stalls on (wave 7, authoring B2)", () => {
  /** The purchase request's references with its intake form saving to `saves`, as the service reads them. */
  const intake = (saves: Record<string, string>, patch: Partial<typeof references> = {}) => ({
    ...references,
    formFields: [
      {
        slug: "purchase-request",
        name: "Equipment loan request",
        fields: Object.entries(saves).map(([slug, attribute]) => ({
          slug,
          label: slug,
          type: "text" as const,
          attribute,
        })),
      },
    ],
    ...patch,
  });
  const found = (d: ProcessDefinition, refs: typeof references, code = "never-applies") =>
    verify(d, refs).findings.filter((f) => f.code === code);
  /** A step no milestone lists, applying when `appliesWhen` holds. */
  const extra = (appliesWhen: Applicability): ProcessDefinition => ({
    ...purchaseRequest,
    requirements: [
      ...purchaseRequest.requirements,
      {
        id: "manager",
        name: "Manager approval",
        kind: "approval",
        dependsOn: ["documents"],
        satisfiedBy: { any: true },
        assignment: { role: "Approver" },
        distinctFromSubmitter: true,
        deadlineBusinessDays: 5,
        appliesWhen,
      },
    ],
  });
  const moreThan = (value: number): Applicability => ({
    all: [when("amount", [{ op: ">", value }])],
  });

  it("never-applies for a condition that contradicts itself, though no milestone lists the step", () => {
    const never = extra({
      all: [when("amount", [{ op: ">", value: 1000 }]), when("amount", [{ op: "<=", value: 500 }])],
    });
    expect(found(never, references)).toEqual([
      findings.neverApplies(
        { id: "manager", name: "Manager approval" },
        "Amount is more than 1,000 and Amount is at most 500",
      ),
    ]);
    expect(found(never, references)[0]?.message).toBe(
      "Manager approval applies when Amount is more than 1,000 and Amount is at most 500, which no case can meet, so it never applies.",
    );
    expect(verify(never, references).blocking).toBe(true);
    // A step added to a running case is told the same.
    const added = never.requirements.at(-1) as Requirement;
    expect(
      verifyRequirement(added, purchaseRequest, references).findings.map((f) => [f.code, f.level]),
    ).toContainEqual(["never-applies", "blocking"]);
    expect(found(extra(moreThan(1000)), references)).toEqual([]);
  });

  it("never-applies for a condition on a fact the intake form does not fill, naming it", () => {
    const manager = extra(moreThan(1000));
    const nowhere = intake({ item: "item" });
    // Legal review's Amount is at least 25,000 is said the same way.
    expect(found(manager, nowhere).map((f) => [f.level, f.requirementIds, f.message])).toEqual([
      [
        "blocking",
        ["legal"],
        expect.stringMatching(/^Legal review applies when Amount is at least/),
      ],
      [
        "blocking",
        ["manager"],
        "Manager approval applies when Amount is more than 1,000, but no case starts with Amount: Equipment loan request does not save an answer to it, and it has no default. So every case skips Manager approval unless someone sets Amount by hand.",
      ],
    ]);
    expect(verify(manager, nowhere).blocking).toBe(true);
    // A field that saves to it, or a default, fills it.
    expect(found(manager, intake({ amount: "amount" }))).toEqual([]);
    const defaulted = intake(
      {},
      {
        attributes: references.attributes.map((a) =>
          a.slug === "amount" ? { ...a, hasDefault: true } : a,
        ),
      },
    );
    expect(found(manager, defaulted)).toEqual([]);
    // Filled by the single audit watch where it starts the process (review S4).
    const watched = intake(
      {},
      {
        attributes: references.attributes.map((a) =>
          a.slug === "amount" ? { ...a, watched: true } : a,
        ),
      },
    );
    expect(found(manager, watched)).toEqual([]);
    // Without the intake form's fields, what a case starts with is not verified.
    expect(found(manager, references)).toEqual([]);
    // A step added to a running case may find its facts set already.
    const added = manager.requirements.at(-1) as Requirement;
    expect(
      verifyRequirement(added, purchaseRequest, nowhere).findings.filter(
        (f) => f.code === "never-applies",
      ),
    ).toEqual([]);
  });

  it("says nothing of a condition that applies while its fact is unset, or one a filled fact can meet", () => {
    const nowhere = intake({ vendor: "vendor" });
    const onManager = (d: ProcessDefinition) =>
      found(d, nowhere).filter((f) => f.requirementIds?.includes("manager"));
    // Applies until someone says otherwise, as Single audit follow-up's findings do.
    expect(onManager(extra({ all: [when("urgent", { not: [false] })] }))).toEqual([]);
    // Vendor is new can apply, whatever Amount holds.
    expect(onManager(extra(largeOrNew))).toEqual([]);
    // Through a table: Vendor risk is high at 100,000 or more, which needs Amount, not Vendor.
    const risky = withTable();
    expect(found(risky, intake({ amount: "amount" }))).toEqual([]);
    expect(found(risky, nowhere).map((f) => f.message)).toEqual([
      "Legal review applies when Vendor risk is high, but no case starts with Amount: Equipment loan request does not save an answer to it, and it has no default. So every case skips Legal review unless someone sets Amount by hand.",
    ]);
    // Several facts are named together.
    const both = extra({
      all: [when("amount", [{ op: ">", value: 1000 }]), when("category", ["it"])],
    });
    expect(found(both, intake({ item: "item" })).at(-1)?.message).toBe(
      "Manager approval applies when Amount is more than 1,000 and Category is it, but no case starts with Amount and Category: Equipment loan request saves an answer to neither, and neither has a default. So every case skips Manager approval unless someone sets Amount and Category by hand.",
    );
  });

  it("a fact of the process's own, set on the case by hand, is a warning, not a block (review S5)", () => {
    const own = intake(
      { amount: "amount" },
      {
        attributes: [
          ...references.attributes,
          { slug: "rush", name: "Rush", type: "checkbox" as const, own: true },
        ],
      },
    );
    const rush = extra({ all: [when("rush", [true])] });
    expect(found(rush, own)).toEqual([]);
    expect(found(rush, own, "set-on-case")).toEqual([
      findings.setOnCase({ id: "manager", name: "Manager approval" }, ["Rush"]),
    ]);
    expect(found(rush, own, "set-on-case")[0]?.message).toBe(
      "Manager approval applies only once someone sets Rush on the case.",
    );
    expect(verify(rush, own).blocking).toBe(false);
    // Where the Record's own fact already blocks it, that is what is said.
    const both = extra({ all: [when("rush", [true]), when("category", ["it"])] });
    expect(found(both, own).map((f) => f.message)).toEqual([
      expect.stringContaining("no case starts with Category:"),
    ]);
    expect(found(both, own, "set-on-case")).toEqual([]);
  });

  it("names only the facts that would let the step apply (review S3)", () => {
    // Urgent is not yes holds while Urgent is not set, so only Amount is the cause.
    const d = extra({
      all: [when("amount", [{ op: ">", value: 5 }]), when("urgent", { not: [true] })],
    });
    expect(found(d, intake({ item: "item" })).at(-1)?.message).toBe(
      "Manager approval applies when Amount is more than 5 and Urgent is no or not set, but no case starts with Amount: Equipment loan request does not save an answer to it, and it has no default. So every case skips Manager approval unless someone sets Amount by hand.",
    );
  });

  it("leaves out a step added only when needed, but not its contradiction (review B2)", () => {
    const nowhere = intake({ item: "item" });
    const added = (patch: Partial<Requirement>): ProcessDefinition => ({
      ...purchaseRequest,
      requirements: [
        ...purchaseRequest.requirements,
        {
          id: "extra",
          name: "Extra check",
          kind: "submission",
          satisfiedBy: { any: true },
          assignment: { role: "Requester" },
          discretionary: true,
          plannableBy: ["Requester"],
          ...patch,
        },
      ],
    });
    const on = (d: ProcessDefinition, code: string) =>
      found(d, nowhere, code).filter((f) => f.requirementIds?.includes("extra"));
    expect(on(added({ appliesWhen: moreThan(5) }), "never-applies")).toEqual([]);
    const party = {
      slug: "supplier",
      name: "Supplier",
      type: "record_reference" as const,
      party: true,
    };
    const asked = added({ assignment: { partyAttribute: "supplier" } });
    expect(
      verify(asked, { ...nowhere, attributes: [...references.attributes, party] }).findings.filter(
        (f) => f.code === "unsatisfiable" && f.requirementIds?.includes("extra"),
      ),
    ).toEqual([]);
    const never = added({
      appliesWhen: {
        all: [when("amount", [{ op: ">", value: 10 }]), when("amount", [{ op: "<", value: 5 }])],
      },
    });
    expect(on(never, "never-applies").map((f) => f.level)).toEqual(["blocking"]);
  });

  it("a day only asked to be set can hold, on a date or a timestamp, one value or several (review B1)", () => {
    const days = [
      { slug: "ends", name: "Ends on", type: "date" as const },
      { slug: "stamped", name: "Stamped", type: "timestamp" as const },
      { slug: "dates", name: "Dates", type: "date" as const, multiValue: true },
      { slug: "stamps", name: "Stamps", type: "timestamp" as const, multiValue: true },
    ];
    const refs = { ...references, attributes: [...references.attributes, ...days] };
    for (const { slug } of days)
      for (const is of ["-", { not: [null] }] as Test["is"][]) {
        const d = extra({ all: [when(slug, is)] });
        expect(found(d, refs), `${slug} ${JSON.stringify(is)}`).toEqual([]);
        const added = d.requirements.at(-1) as Requirement;
        expect(
          verifyRequirement(added, purchaseRequest, refs).findings.filter(
            (f) => f.code === "never-applies",
          ),
        ).toEqual([]);
      }
  });

  it("says once what a condition naming what does not exist, or of the wrong type, already says (review N2)", () => {
    const unknown = extra({ all: [when("colour", ["red"])] });
    expect(found(unknown, references)).toEqual([]);
    expect(found(unknown, references, "unknown-reference")).toHaveLength(1);
    const mistyped = extra({ all: [when("amount", ["many"])] });
    expect(found(mistyped, references)).toEqual([]);
    expect(found(mistyped, references, "test-type-mismatch")).toHaveLength(1);
  });

  it("unsatisfiable for a step asking a party's people when nothing fills the party", () => {
    const party = {
      slug: "supplier",
      name: "Supplier",
      type: "record_reference" as const,
      party: true,
    };
    const asked: ProcessDefinition = {
      ...purchaseRequest,
      requirements: [
        ...purchaseRequest.requirements,
        {
          id: "questionnaire",
          name: "Supplier questionnaire",
          kind: "submission",
          dependsOn: ["documents"],
          satisfiedBy: { any: true },
          assignment: { partyAttribute: "supplier" },
        },
      ],
    };
    const attributes = [...references.attributes, party];
    const stalled = found(asked, intake({ amount: "amount" }, { attributes }), "unsatisfiable");
    expect(stalled.map((f) => [f.level, f.requirementIds, f.message])).toEqual([
      [
        "blocking",
        ["questionnaire"],
        "Supplier questionnaire asks the people invited for Supplier, but no case starts with Supplier: Equipment loan request does not save an answer to it, and it has no default. So no one is asked unless someone sets Supplier by hand.",
      ],
    ]);
    expect(
      found(
        asked,
        intake({ amount: "amount", supplier: "supplier" }, { attributes }),
        "unsatisfiable",
      ),
    ).toEqual([]);
    // Where its condition already needs the party set, that is said once (review N2).
    const needs: ProcessDefinition = {
      ...asked,
      requirements: asked.requirements.map((r) =>
        r.id === "questionnaire"
          ? { ...r, appliesWhen: { all: [when("supplier", { not: [null] })] } }
          : r,
      ),
    };
    const refs = intake({ amount: "amount" }, { attributes });
    expect(found(needs, refs, "unsatisfiable")).toEqual([]);
    expect(found(needs, refs).map((f) => f.requirementIds)).toEqual([["questionnaire"]]);
    // A party of the process's own is set on the case by hand: a warning.
    const own = intake(
      { amount: "amount" },
      { attributes: [...references.attributes, { ...party, own: true }] },
    );
    expect(found(asked, own, "unsatisfiable")).toEqual([]);
    expect(found(asked, own, "set-on-case").map((f) => f.message)).toEqual([
      "Supplier questionnaire asks the people invited for Supplier, so it asks no one until someone sets Supplier on the case.",
    ]);
  });
});
