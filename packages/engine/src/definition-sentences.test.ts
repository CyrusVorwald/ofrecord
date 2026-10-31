import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { purchaseRequest, references, withRequirement } from "./fixtures/purchase-request.ts";
import { definitionNames, expectWritten, name, sampleNames } from "./fixtures/writing.ts";

/** A requirement an App decides (ADR 0014), named by the installation's name, not its slug. */
describe("an App a requirement asks", () => {
  const byApp = withRequirement("documents", { assignment: { app: "expense-sync" } });
  const apps = [{ slug: "expense-sync", name: "Expense sync" }];

  it("is said by its name where the App is installed", () => {
    expect(definitionSentences(byApp, { ...references, apps }).requirements.documents).toContain(
      "the app Expense sync",
    );
    expect(definitionChanges(purchaseRequest, byApp, { ...references, apps })).toContain(
      "Quote is now asked of the app Expense sync.",
    );
  });

  it("keeps its slug where no installation names it", () => {
    expect(definitionSentences(byApp, references).requirements.documents).toContain(
      "the app expense-sync",
    );
  });
});

describe("how a definition is said", () => {
  it("says each part of a definition in one sentence, by the rules", () => {
    const sentences = definitionSentences(purchaseRequest, references);
    expect(sentences).toEqual({
      requirements: {
        documents:
          "Quote: a submission by anyone with the Requester role, asking for the quote, taking a justification if one is added.",
        budget:
          "Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due within 72 hours.",
        legal:
          "Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
        approval:
          "Approval: an approval by anyone with the Approver role, after the Reviewed milestone, under Delegation of authority, by someone other than whoever submitted the case or decided Quote, due within 10 business days; Reject rejects the case.",
      },
      stages: {
        review:
          "The Review stage begins when the case starts and completes at the Reviewed milestone.",
        decision:
          "The Decision stage begins at the Reviewed milestone and completes at the Approved milestone.",
      },
      milestones: {
        reviewed: "Reviewed requires Quote, Budget review, and Legal review.",
        approved: "Approved requires Approval and ends the case as approved.",
      },
    });
    // Every other clause, over sample names: members, decisions needed, a document's role and
    // minimum, the evidence minimum, a part added only when needed, no one asked, an id no part
    // has, and a milestone that requires nothing.
    const r = { id: "r", name: name.requirement, kind: "acknowledgement" as const };
    const other = (fields: Partial<Requirement>): Requirement => ({
      ...r,
      satisfiedBy: { any: true },
      assignment: { role: name.role },
      ...fields,
    });
    const sampled = definitionSentences(
      {
        ...purchaseRequest,
        requirements: [
          other({ satisfiedBy: { atLeast: 2 }, discretionary: true, deadlineHours: 1 }),
          other({
            id: "o",
            name: name.other,
            satisfiedBy: { all: true },
            assignment: { members: ["ana@example.org", "sam@example.org"] },
            requires: {
              documents: [
                { type: "quote", role: "Signed Form" },
                { type: "budget", min: 2 },
              ],
              evidence: { min: 1 },
            },
          }),
          other({
            id: "n",
            assignment: { members: [] },
            dependsOn: ["gone"],
            distinctFrom: ["gone"],
          }),
        ],
        stages: [{ id: "s", name: name.other, requirements: [], completesAt: "gone" }],
        milestones: [
          { id: "m", name: name.milestone, requires: [] },
          { id: "f", name: name.outcome, requires: ["gone"], final: "approved" },
        ],
      },
      { ...references, policies: [{ slug: "p", name: name.policy }] },
    );
    expect(sampled.requirements).toEqual({
      r: `${name.requirement}: an acknowledgement by anyone with the ${name.role} role, needing 2 decisions, due within 1 hour, added only when needed.`,
      o: `${name.other}: an acknowledgement by ana@example.org and sam@example.org, needing a decision from each person asked, asking for the Signed Form, 2 budget documents, and 1 piece of evidence.`,
      n: `${name.requirement}: an acknowledgement, with no one asked, after gone, by someone other than whoever decided gone.`,
    });
    const worded = definitionSentences(
      {
        ...purchaseRequest,
        requirements: [
          other({
            satisfiedBy: { atLeast: 1 },
            assignment: { members: ["ana@example.org", "sam@example.org"] },
            requires: { documents: [{ type: "quote", min: 1 }] },
            distinctFrom: ["documents", "budget"],
          }),
        ],
      },
      references,
    );
    expect(worded.requirements.r).toBe(
      `${name.requirement}: an acknowledgement by ana@example.org or sam@example.org, asking for the quote, by someone other than whoever decided documents or budget.`,
    );
    expect(sampled.stages).toEqual({
      s: `The ${name.other} stage begins when the case starts and completes at gone.`,
    });
    expect(sampled.milestones).toEqual({
      m: `${name.milestone} requires nothing.`,
      f: `${name.outcome} requires gone and ends the case as approved.`,
    });
    expectWritten(
      [sentences, sampled].flatMap((s) => [
        ...Object.values(s.requirements),
        ...Object.values(s.stages),
        ...Object.values(s.milestones),
      ]),
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "Procurement policy",
        "Delegation of authority",
        "Signed Form",
        "Amount",
      ],
    );
  });
});
