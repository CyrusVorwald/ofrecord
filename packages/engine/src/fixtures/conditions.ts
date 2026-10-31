import type { ConditionSpec, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { CaseState } from "../state.ts";
import { withRequirement } from "./purchase-request.ts";
import { actors, at, caseWith, decide, decision, document, okAt } from "./state.ts";

/**
 * Conditions (docs/process-definition.md, Conditions; docs/case-model.md, Evaluation): Legal review
 * approves with a condition Sam Lee provides and Lee Park verifies, the case the conditions tests and
 * the command tests share.
 */
const ok = okAt(at(10));

export const hint = "Name what the vendor must send before the order goes out.";
export const condition = (
  blocks: ConditionSpec["blocks"] = { milestone: "approved" },
): ConditionSpec => ({
  text: hint,
  owner: { role: "Requester" },
  verifier: { role: "Legal" },
  blocks,
});
export const outcomes = (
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
export const conditional = (
  c?: ConditionSpec,
  patch: Partial<Requirement> = {},
): ProcessDefinition => withRequirement("legal", { outcomes: outcomes(c), ...patch });

const quote = document(2, "documents", "doc-quote", "v1", { documentTypeSlug: "quote" });
const justification = document(3, "documents", "doc-just", "v1", {
  documentTypeSlug: "justification",
});
export const provide = "legal-condition-1-provide";
export const verifyId = "legal-condition-1-verify";
/** Legal review open to Ana Ruiz, with the documents submitted and the budget approved. */
export const ready = (definition = conditional(), verifiers = ["lee"]): CaseState =>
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

export const withCondition = decide("legal", "Approve with conditions", {
  conditionText: "Provide the insurance certificate",
});
/** Approval approved by Kim Chen, with the Condition set first. */
export const conditioned = (definition?: ProcessDefinition) => {
  const set = ok(ready(definition), withCondition, actors.ana);
  return { set, approved: ok(set.state, decide("approval", "Approve"), actors.kim, at(11)) };
};
