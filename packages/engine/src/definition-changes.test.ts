import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { definitionChanges, separationTurnedOff } from "./definition-changes.ts";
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
