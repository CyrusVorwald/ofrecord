import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { builtinRoles } from "../permissions.ts";

/**
 * A Template: a Process with the Forms, Policies, Roles, Object, and document types it names,
 * installable in one step (docs/glossary.md). This is the purchase request with placeholder
 * Policy texts; package 12 replaces them with real citations.
 */
export interface Template {
  /** What `enable-template` takes as `template`. */
  name: string;
  title: string;
  /** One line saying what the template is for, as `list-templates` shows it. */
  description: string;
  object: {
    name: string;
    pluralName: string;
    slug: string;
    attributes: {
      slug: string;
      name: string;
      type: string;
      required?: boolean;
      config?: Record<string, unknown>;
    }[];
  };
  /** Each Role by name, with the permissions it is created with where the Organization has none. */
  roles: Record<string, readonly string[]>;
  documentTypes: { slug: string; name: string }[];
  policies: {
    slug: string;
    name: string;
    citation?: string;
    text: string;
    effectiveFrom: string;
  }[];
  form: { slug: string; name: string; schema: FormSchema };
  process: { slug: string; name: string; definition: ProcessDefinition };
}

/** The example in docs/process-definition.md. The engine's test fixture is a copy of this; the template is product data. */
const purchaseRequest: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote and justification",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      requires: { documents: [{ type: "quote" }, { type: "justification" }] },
    },
    {
      id: "budget",
      name: "Budget review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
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
      cites: ["procurement-policy"],
    },
    {
      id: "approval",
      name: "Approval",
      kind: "approval",
      dependsOn: ["reviewed"],
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
      distinctFrom: ["documents"],
      cites: ["delegation-of-authority"],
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

export const purchaseRequestTemplate = {
  name: "purchase-request",
  title: "Purchase request",
  description:
    "A purchase with its quote and justification, reviewed by Finance and Legal, then approved.",
  object: {
    name: "Purchase request",
    pluralName: "Purchase requests",
    slug: "purchase-request",
    attributes: [
      { slug: "amount", name: "Amount", type: "currency", required: true },
      { slug: "vendor", name: "Vendor", type: "text", required: true },
      { slug: "urgent", name: "Urgent", type: "checkbox" },
      {
        slug: "category",
        name: "Category",
        type: "select",
        config: {
          options: [
            { id: "equipment", label: "Equipment" },
            { id: "services", label: "Services" },
            { id: "software", label: "Software" },
          ],
        },
      },
    ],
  },
  roles: {
    Requester: ["project.read", "project.write", "project.assignments.complete"],
    Finance: builtinRoles.Contributor,
    Legal: builtinRoles.Contributor,
    Approver: builtinRoles.Contributor,
  },
  documentTypes: [
    { slug: "quote", name: "Quote" },
    { slug: "justification", name: "Justification" },
    { slug: "budget", name: "Budget" },
  ],
  policies: [
    {
      slug: "procurement-policy",
      name: "Procurement policy",
      citation: "Procurement policy, section 3",
      text: "Purchases are reviewed for budget availability before approval. Purchases of 25,000 or more are reviewed by legal counsel.",
      effectiveFrom: "2024-01-01",
    },
    {
      slug: "delegation-of-authority",
      name: "Delegation of authority",
      citation: "Delegation of authority, schedule A",
      text: "An approver may approve purchases within the limits delegated to their role.",
      effectiveFrom: "2024-01-01",
    },
  ],
  form: {
    slug: "purchase-request",
    name: "Purchase request",
    schema: {
      schemaVersion: 1,
      fields: [
        {
          slug: "amount",
          label: "Amount",
          type: "currency",
          currency: "USD",
          required: true,
          attribute: "amount",
        },
        { slug: "vendor", label: "Vendor", type: "text", required: true, attribute: "vendor" },
        { slug: "urgent", label: "Urgent", type: "checkbox", attribute: "urgent" },
        {
          slug: "category",
          label: "Category",
          type: "select",
          attribute: "category",
          options: [
            { id: "equipment", label: "Equipment" },
            { id: "services", label: "Services" },
            { id: "software", label: "Software" },
          ],
        },
        { slug: "reason", label: "Reason for the purchase", type: "text", required: true },
      ],
    },
  },
  process: { slug: "purchase-request", name: "Purchase request", definition: purchaseRequest },
} satisfies Template;

export const templates: Record<string, Template> = {
  [purchaseRequestTemplate.name]: purchaseRequestTemplate,
};
