import type { Check, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { preview } from "./commands/run.ts";
import {
  definitionChanges,
  definitionChangesByPart,
  separationTurnedOff,
} from "./definition-changes.ts";
import { check, withChecks } from "./fixtures/checks.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";
import { actors, at, caseWith } from "./fixtures/state.ts";
import { definitionNames, expectWritten, name, sampleNames } from "./fixtures/writing.ts";

const quote = check("quote", "Quote check");
const before = withChecks({ requirements: { documents: [quote] } });
const changes = (checks: (typeof quote)[]) =>
  definitionChanges(before, withChecks({ requirements: { documents: checks } }), references);

describe("definitionChanges of checks", () => {
  it("says a setting alone moves", () => {
    expect(changes([{ ...quote, setting: "require" }])).toEqual([
      "Quote check moves from advise to require.",
    ]);
  });

  it("says a check is added", () => {
    expect(changes([quote, check("named", "Vendor named")])).toEqual([
      "This adds the check Vendor named.",
    ]);
  });

  it("says a check changes when more than its setting does", () => {
    expect(changes([{ ...quote, question: "Is it signed?" }])).toEqual([
      "This changes the check Quote check.",
    ]);
    expect(changes([{ ...quote, question: "Is it signed?", setting: "require" }])).toEqual([
      "This changes the check Quote check.",
    ]);
  });
});

describe("definitionChanges of a requirement's switches", () => {
  it("says a requirement now asks, and no longer asks, for an access code (wave 7)", () => {
    const asking = {
      ...before,
      requirements: before.requirements.map((r) =>
        r.id === "documents" ? { ...r, requireAccessCode: true } : r,
      ),
    };
    const name = before.requirements.find((r) => r.id === "documents")?.name;
    expect(definitionChanges(before, asking, references)).toEqual([
      `${name} now asks for an access code.`,
    ]);
    expect(definitionChanges(asking, before, references)).toEqual([
      `${name} no longer asks for an access code.`,
    ]);
  });
});

describe("definitionChangesByPart", () => {
  it("tells each change with the part it is about, the same sentences in the same order", () => {
    const [first, ...rest] = before.requirements;
    if (!first) throw new Error("The fixture has a requirement.");
    const renamed = {
      ...before,
      requirements: [{ ...first, name: `${first.name} again` }, ...rest],
    };
    const told = definitionChangesByPart(before, renamed, references);
    expect(told.map((c) => c.sentence)).toEqual(definitionChanges(before, renamed, references));
    expect(told.map((c) => c.part)).toEqual([first.id]);
    // The process's own settings belong to no part.
    const described = { ...before, description: "Another description." };
    expect(definitionChangesByPart(before, described, references).map((c) => c.part)).toEqual([
      null,
    ]);
  });

  it("tells a stage's, a milestone's and a removed part's changes with their ids, and an order with none", () => {
    const [review, decision] = purchaseRequest.stages ?? [];
    const [reviewed, approved] = purchaseRequest.milestones;
    if (!review || !decision || !reviewed || !approved) throw new Error("The fixture has both.");
    const after: ProcessDefinition = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.filter((r) => r.id !== "legal"),
      stages: [decision, { ...review, name: "Intake" }],
      milestones: [
        { ...reviewed, requires: reviewed.requires.filter((id) => id !== "legal") },
        approved,
      ],
    };
    expect(
      definitionChangesByPart(purchaseRequest, after, references).map((c) => [c.part, c.sentence]),
    ).toEqual([
      ["legal", "Legal review removed."],
      ["review", "Review stage renamed to Intake."],
      [null, "The order of the stages changed."],
      ["reviewed", "The Reviewed milestone no longer requires Legal review."],
    ]);
  });
});

describe("separation of duties turned off", () => {
  const off = (id: string, patch: Partial<Requirement> = {}) =>
    withRequirement(id, { distinctFromSubmitter: false, ...patch });
  const ids = (before: ProcessDefinition | null, after: ProcessDefinition) =>
    separationTurnedOff(before, after).map((r) => r.id);

  it("names each review or approval the submitter may now decide, and nothing else", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Security" },
    };
    const withSecurity = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, security],
    };
    expect(ids(null, purchaseRequest)).toEqual([]);
    expect(ids(null, off("budget"))).toEqual(["budget"]);
    expect(ids(purchaseRequest, withSecurity)).toEqual(["security"]);
    expect(ids(purchaseRequest, off("documents", { kind: "review" }))).toEqual(["documents"]);
    expect(ids(purchaseRequest, off("budget"))).toEqual(["budget"]);
    expect(ids(off("budget"), off("budget"))).toEqual([]);
    expect(ids(purchaseRequest, purchaseRequest)).toEqual([]);
  });

  it("says in the version's changes that the submitter may now decide it, or no longer may", () => {
    expect(definitionChanges(purchaseRequest, off("budget"), references)).toContain(
      "Budget review may now be decided by the person who submitted the case.",
    );
    expect(definitionChanges(off("budget"), purchaseRequest, references)).toContain(
      "Budget review may no longer be decided by the person who submitted the case.",
    );
  });
});

describe("how a new version's changes are said", () => {
  it("says what a new version changes, one sentence each, by the rules", () => {
    const [documents, budget, , approval] = purchaseRequest.requirements as Requirement[];
    const added = {
      id: "x",
      name: name.other,
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: name.role },
    };
    const edited: ProcessDefinition = {
      ...purchaseRequest,
      intake: "other-form",
      description: "Bought with care.",
      impact: { onFactChange: "keep" },
      requirements: [
        {
          ...(documents as Requirement),
          name: name.requirement,
          satisfiedBy: { all: true },
          assignment: { members: ["ana@example.org", "sam@example.org"] },
          requires: { documents: [{ type: "quote" }, { type: "budget" }] },
        },
        {
          ...(approval as Requirement),
          dependsOn: ["budget"],
          satisfiedBy: { atLeast: 2 },
          enforcement: "mandatory",
          appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 1000 }] }] },
          distinctFrom: ["documents", "budget"],
          deadlineHours: 24,
          deadlineBusinessDays: undefined,
          outcomes: [{ name: "Approve", effect: "satisfies" }],
          requireSignIn: true,
        },
        {
          ...(budget as Requirement),
          kind: "approval",
          dependsOn: ["documents", "x"],
          cites: ["delegation-of-authority"],
          deadlineHours: 48,
          discretionary: true,
          description: "Checks the budget.",
        },
        added,
      ],
      stages: [
        {
          id: "review",
          name: "Intake",
          requirements: ["documents", "x"],
          completesAt: "approved",
        },
        {
          id: "decision",
          name: "Decision",
          requirements: ["approval", "budget"],
          completesAt: "approved",
        },
        { id: "sign-off", name: "Sign-off", requirements: [], completesAt: "approved" },
      ],
      milestones: [
        {
          id: "reviewed",
          name: "Reviewed",
          requires: ["documents", "budget", "x"],
          final: "closed",
        },
        { id: "approved", name: "Approved", requires: ["approval"] },
        { id: "f", name: name.milestone, requires: ["approval"], final: "approved" },
      ],
    };
    const changes = definitionChanges(purchaseRequest, edited, references);
    expect(changes).toEqual([
      `Quote renamed to ${name.requirement}.`,
      `${name.requirement} is now asked of ana@example.org and sam@example.org.`,
      `${name.requirement} now needs a decision from each person asked.`,
      `${name.requirement} now asks for the budget.`,
      `${name.requirement} no longer asks for the justification.`,
      // The justification it took if one was added (min 0) is gone with its entry.
      `Other settings of ${name.requirement} changed.`,
      "Approval now needs 2 decisions.",
      "Approval now waits for Budget review.",
      "Approval no longer waits for the Reviewed milestone.",
      "Approval now applies when Amount is at least 1,000.",
      "Approval now needs a different decider from Budget review.",
      "Approval is now due within 24 hours, not within 10 business days.",
      "Approval is now mandatory.",
      "The outcomes of Approval changed.",
      "Other settings of Approval changed.",
      "Budget review is now an approval.",
      `Budget review now waits for ${name.other}.`,
      "Budget review now cites Delegation of authority.",
      "Budget review no longer cites Procurement policy.",
      "Budget review is now due within 48 hours, not 72.",
      "Budget review is now added only when needed.",
      "Budget review has a new description.",
      "Budget review is now in the Decision stage.",
      `${name.other} added: a review by anyone with the ${name.role} role.`,
      "Legal review removed.",
      "Review stage renamed to Intake.",
      "The Intake stage now completes at the Approved milestone.",
      "The Decision stage now begins when the case starts.",
      "Sign-off stage added.",
      `The Reviewed milestone now requires ${name.other}.`,
      "The Reviewed milestone no longer requires Legal review.",
      "The Reviewed milestone now ends the case as closed.",
      "The Approved milestone no longer ends the case.",
      `${name.milestone} milestone added.`,
      "The intake form changed.",
      "The description of the process changed.",
      "Other settings of the process changed.",
    ]);
    // Against no version every part is added; against itself nothing changes.
    const first = definitionChanges(null, purchaseRequest, references);
    expect(first).toEqual([
      "Quote added: a submission by anyone with the Requester role, asking for the quote, taking a justification if one is added.",
      "Budget review added: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due within 72 hours.",
      "Legal review added: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
      "Approval added: an approval by anyone with the Approver role, after the Reviewed milestone, under Delegation of authority, by someone other than whoever submitted the case or decided Quote, due within 10 business days; Reject rejects the case.",
      "Review stage added.",
      "Decision stage added.",
      "Reviewed milestone added.",
      "Approved milestone added.",
    ]);
    expect(
      definitionChanges(purchaseRequest, structuredClone(purchaseRequest), references),
    ).toEqual([]);
    // A stage and a milestone removed, the rest reordered, settings dropped, and members emptied.
    const [intake, , signOff] = edited.stages as NonNullable<ProcessDefinition["stages"]>;
    const [reviewed, approved] = edited.milestones;
    const dropped = definitionChanges(
      edited,
      {
        ...edited,
        requirements: edited.requirements.map((r) => {
          const { description: _d, deadlineHours: _h, discretionary: _x, ...kept } = r;
          const { appliesWhen: _a, enforcement: _e, ...applying } = r;
          if (r.id === "budget") return kept;
          if (r.id === "approval") return { ...applying, distinctFrom: ["budget"] };
          return r.id === "documents" ? { ...r, assignment: { members: [] } } : r;
        }),
        stages: [signOff, { ...intake, entersWhen: "approved" }] as typeof edited.stages,
        milestones: [approved, reviewed] as typeof edited.milestones,
      },
      references,
    );
    expect(dropped).toEqual([
      `${name.requirement} is now asked of no one.`,
      "Approval now applies to every case.",
      `Approval no longer needs a different decider from ${name.requirement}.`,
      "Approval is no longer mandatory.",
      "Approval is now in no stage.",
      "Budget review no longer has a deadline.",
      "Budget review is no longer added only when needed.",
      "Budget review no longer has a description.",
      "Budget review is now in no stage.",
      "The Intake stage now begins at the Approved milestone.",
      "Decision stage removed.",
      "The order of the stages changed.",
      `${name.milestone} milestone removed.`,
      "The order of the milestones changed.",
    ]);
    expectWritten(
      [...changes, ...first, ...dropped],
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "Intake",
        "Sign-off",
        "Procurement policy",
        "Delegation of authority",
        "Amount",
      ],
    );
  });
  it("says which checks a migration and a saved version add, remove, and change, by the rules", () => {
    const named = (...ids: string[]) => ids.map((id) => check(id, `${id} Record Check`));
    const migrate = (from: Check[], to: Check[], onto = "documents") => {
      const p = preview(
        caseWith({ definition: withChecks({ requirements: { documents: from } }) }),
        { command: "migrate-case", definition: withChecks({ requirements: { [onto]: to } }) },
        actors.kim,
        at(9),
      );
      return p.ok ? p.difference.sentences : [];
    };
    const sentences = [
      migrate(named("Alpha", "Beta"), [
        check("Alpha", "Alpha Record Check", { setting: "require" }),
        ...named("Gamma", "Delta"),
      ]),
      migrate(named("Alpha"), named("Alpha", "Beta")),
      migrate(named("Alpha", "Beta", "Gamma"), [
        ...named("Alpha"),
        check("Beta", "Beta Record Check", { question: "Is it signed?" }),
      ]),
      // A check moved to another requirement as it was reads and runs elsewhere, so it changes.
      migrate(named("Alpha"), named("Alpha"), "budget"),
    ];
    expect(sentences).toEqual([
      [
        "Nothing about this case changes.",
        "This adds the checks Gamma Record Check and Delta Record Check.",
        "This removes the check Beta Record Check.",
        "This changes the check Alpha Record Check.",
      ],
      ["Nothing about this case changes.", "This adds the check Beta Record Check."],
      [
        "Nothing about this case changes.",
        "This removes the check Gamma Record Check.",
        "This changes the check Beta Record Check.",
      ],
      ["Nothing about this case changes.", "This changes the check Alpha Record Check."],
    ]);
    expectWritten(sentences.flat(), [
      "Alpha Record Check",
      "Beta Record Check",
      "Gamma Record Check",
      "Delta Record Check",
    ]);
    // A saved version's changes give a setting moved alone its own sentence; the preview does not.
    const version = definitionChanges(
      withChecks({ requirements: { documents: named("Alpha", "Beta") } }),
      withChecks({
        requirements: {
          documents: [
            check("Alpha", "Alpha Record Check", { setting: "require" }),
            check("Beta", "Beta Record Check", { setting: "decide", question: "Is it signed?" }),
          ],
        },
      }),
      references,
    );
    expect(version).toEqual([
      "This changes the check Beta Record Check.",
      "Alpha Record Check moves from advise to require.",
    ]);
    expectWritten(version, ["Alpha Record Check", "Beta Record Check"]);
  });
});
