import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { builtinRoles } from "../permissions.ts";
import type { ObjectSeed } from "../records/index.ts";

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
  object: ObjectSeed;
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
  process: { slug: string; definition: ProcessDefinition };
}

/** The example in docs/process-definition.md; a test holds the engine's fixture equal to it. */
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
  // Its Checks, each advising: one on the intake Form, which answers while the requester types,
  // and two on the quote (docs/assisted-submission.md, The Check); and a Return's asks, advising.
  returnAsks: { setting: "advise" },
  forms: [
    {
      form: "purchase-request",
      checks: [
        {
          id: "vendor-named",
          name: "Vendor named",
          question: "Is the vendor a placeholder rather than a company's name?",
          answer: { type: "yes_no", expect: "no" },
          reads: [{ field: "vendor" }],
          setting: "advise",
          advice: "Name the vendor as it appears on the quote.",
        },
      ],
    },
  ],
  documentTypes: [
    {
      type: "quote",
      checks: [
        {
          id: "vendor-on-quote",
          name: "Vendor on quote",
          question: "Does the quote name the same vendor as the request?",
          answer: { type: "yes_no" },
          reads: [{ document: "quote" }, { field: "vendor" }],
          setting: "advise",
          advice: "Replace the quote with one that names the vendor on the request.",
        },
        {
          id: "quote-amount",
          name: "Quoted amount",
          question: "What total does the quote ask for?",
          answer: { type: "value", of: "amount", compare: { op: "=", with: { field: "amount" } } },
          reads: [{ document: "quote" }],
          setting: "advise",
          advice: "Replace the quote with one whose total matches the request.",
        },
      ],
    },
  ],
};

const categoryOptions = [
  { id: "equipment", label: "Equipment" },
  { id: "services", label: "Services" },
  { id: "software", label: "Software" },
];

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
      {
        slug: "amount",
        name: "Amount",
        type: "currency",
        required: true,
        config: { currency: "USD" },
      },
      { slug: "vendor", name: "Vendor", type: "text", required: true },
      { slug: "urgent", name: "Urgent", type: "checkbox" },
      {
        slug: "category",
        name: "Category",
        type: "select",
        config: { options: categoryOptions },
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
          options: categoryOptions,
        },
        { slug: "reason", label: "Reason for the purchase", type: "text", required: true },
      ],
    },
  },
  process: { slug: "purchase-request", definition: purchaseRequest },
} satisfies Template;

export const templates: Record<string, Template> = {
  [purchaseRequestTemplate.name]: purchaseRequestTemplate,
};
