import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  definitionChanges,
  definitionChangesByPart,
  separationTurnedOff,
} from "./definition-changes.ts";
import { check, withChecks } from "./fixtures/checks.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";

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
