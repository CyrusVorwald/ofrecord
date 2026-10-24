import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { Names, References } from "../state.ts";

/** The example in docs/process-definition.md, with the references and names a service would resolve. */
export const purchaseRequest: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      requires: { documents: [{ type: "quote" }, { type: "justification", min: 0 }] },
    },
    {
      id: "budget",
      name: "Budget review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      distinctFromSubmitter: true,
      cites: ["procurement-policy"],
      deadlineHours: 72,
    },
    {
      id: "legal",
      name: "Legal review",
      kind: "review",
      enforcement: "mandatory",
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
      distinctFromSubmitter: true,
      cites: ["procurement-policy"],
      deadlineBusinessDays: 5,
    },
    {
      id: "approval",
      name: "Approval",
      kind: "approval",
      dependsOn: ["reviewed"],
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
      distinctFrom: ["documents"],
      distinctFromSubmitter: true,
      cites: ["delegation-of-authority"],
      deadlineBusinessDays: 10,
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents"] },
        { name: "Reject", effect: "rejects" },
      ],
    },
  ],
  stages: [
    {
      id: "review",
      name: "Review",
      requirements: ["documents", "budget", "legal"],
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
  milestones: [
    { id: "reviewed", name: "Reviewed", requires: ["documents", "budget", "legal"] },
    { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
  ],
};

export const references: References = {
  roles: ["Requester", "Finance", "Legal", "Approver"],
  forms: ["purchase-request"],
  policies: [
    { slug: "procurement-policy", name: "Procurement policy" },
    { slug: "delegation-of-authority", name: "Delegation of authority" },
  ],
  attributes: [
    { slug: "item", name: "Item", type: "text" },
    { slug: "amount", name: "Amount", type: "currency" },
    { slug: "vendor", name: "Vendor", type: "text" },
    { slug: "urgent", name: "Urgent", type: "checkbox" },
    { slug: "category", name: "Category", type: "select" },
  ],
  members: ["ana@example.org", "sam@example.org", "lee@example.org"],
  documentTypes: [
    { slug: "quote", name: "Quote" },
    { slug: "justification", name: "Justification" },
    { slug: "budget", name: "Budget" },
  ],
};

export const names: Names = {
  actors: { ana: "Ana Ruiz", sam: "Sam Lee", lee: "Lee Park", kim: "Kim Chen", system: "System" },
  attributes: { amount: "Amount" },
  documentTypes: { quote: "Quote", justification: "Justification", budget: "Budget" },
  documents: {},
  forms: { "vendor-questionnaire": "Vendor questionnaire" },
};

/** A copy with one Requirement patched. */
export function withRequirement(
  id: string,
  patch: Partial<Requirement>,
  base = purchaseRequest,
): ProcessDefinition {
  return {
    ...base,
    requirements: base.requirements.map((r) => (r.id === id ? { ...r, ...patch } : r)),
  };
}

export function withMilestone(
  id: string,
  patch: Partial<ProcessDefinition["milestones"][number]>,
  base = purchaseRequest,
): ProcessDefinition {
  return {
    ...base,
    milestones: base.milestones.map((m) => (m.id === id ? { ...m, ...patch } : m)),
  };
}

/**
 * The purchase request as it asked before wave 7, for both the quote and a justification document:
 * a submission short of two documents, which the tests of several missing documents read.
 */
export const bothDocuments = withRequirement("documents", {
  requires: { documents: [{ type: "quote" }, { type: "justification" }] },
});
