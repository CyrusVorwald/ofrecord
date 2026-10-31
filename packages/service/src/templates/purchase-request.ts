import type { ProcessDefinition } from "@ofrecord/schemas";
import { builtinRoles } from "../permissions.ts";
import { advises, formOf, objectOf, options, type TemplateAttribute, work } from "./build.ts";
import type { Template } from "./index.ts";
import { minutesOutline } from "./outlines.ts";

/** The example in docs/process-definition.md; a test holds the engine's fixture equal to it. */
/** The process's one line, in the template list and on New case. */
const description = "A purchase with its quote, reviewed by Finance and Legal, then approved.";

const purchaseRequest: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  // What New case shows under the process's name (wave 7, CMP-8), the template's own line.
  description,
  intake: "purchase-request",
  requirements: [
    work({
      id: "documents",
      name: "Quote",
      kind: "submission",
      assignment: { role: "Requester" },
      // Why it is needed is typed on the form, the justification of record; a justification
      // document is taken if one is added, never asked for (owner, 22 October; DECISIONS.md).
      requires: { documents: [{ type: "quote" }, { type: "justification", min: 0 }] },
    }),
    work({
      id: "budget",
      name: "Budget review",
      dependsOn: ["documents"],
      assignment: { role: "Finance" },
      distinctFromSubmitter: true,
      cites: ["procurement-policy"],
      deadlineHours: 72,
    }),
    work({
      id: "legal",
      name: "Legal review",
      enforcement: "mandatory",
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
      dependsOn: ["documents"],
      assignment: { role: "Legal" },
      distinctFromSubmitter: true,
      cites: ["procurement-policy"],
      deadlineBusinessDays: 5,
    }),
    work({
      id: "approval",
      name: "Approval",
      kind: "approval",
      dependsOn: ["reviewed"],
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
    }),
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
  // Page skeletons (ADR 0016, section 7): the budget memo the Budget review rests on, and minutes.
  outlines: [
    {
      id: "budget-memo",
      kind: "memo",
      name: "Budget memo",
      requirement: "budget",
      facts: ["item", "amount", "vendor"],
      sections: [
        {
          heading: "What is being bought",
          instruction:
            "The item, the vendor, and the amount, as the request and the quote state them.",
        },
        {
          heading: "Budget and quotes",
          instruction: "Whether the budget covers it, and what the quotes show. Cite the quote.",
        },
        {
          heading: "Open questions",
          instruction: "What is still missing or in conflict, and who was asked for it.",
        },
        {
          heading: "Recommendation",
          instruction: "Approve, return with asks, or reject, and why.",
        },
      ],
    },
    minutesOutline("review-minutes", "Review meeting minutes"),
  ],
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
        advises("quote", {
          id: "vendor-on-quote",
          name: "Vendor on quote",
          question: "Is the quote from the vendor the request names?",
          answer: { type: "yes_no" },
          reads: [{ document: "quote" }, { field: "vendor" }],
          advice: "Replace the quote with one from the vendor on the request.",
        }),
        // The vendor's name as the quote gives it, offered under Vendor with Use and never filled,
        // as the quote's total is under Amount (wave 7; the challenge offers Amount and Vendor).
        advises("quote", {
          id: "quote-vendor",
          name: "Quoted vendor",
          question: "Which vendor issued the quote?",
          answer: { type: "value", of: "text", compare: { op: "=", with: { field: "vendor" } } },
          advice: "Replace the quote with one from the vendor on the request.",
        }),
        advises("quote", {
          id: "quote-amount",
          name: "Quoted amount",
          question: "What total does the quote ask for?",
          answer: { type: "value", of: "amount", compare: { op: "=", with: { field: "amount" } } },
          advice: "Replace the quote with one whose total matches the request.",
        }),
      ],
    },
  ],
};

// Item first: what is bought names each request (owner, 21 October, OWN-4), as Airwallex's
// purchase request asks "What would you like to purchase?" before anything else.
const attributes: TemplateAttribute[] = [
  {
    slug: "item",
    name: "Item",
    type: "text",
    required: true,
    description: "What is being bought, in a few words.",
  },
  { slug: "amount", name: "Amount", type: "currency", required: true },
  { slug: "vendor", name: "Vendor", type: "text", required: true },
  { slug: "urgent", name: "Urgent", type: "checkbox" },
  {
    slug: "category",
    name: "Category",
    type: "select",
    options: options("Equipment", "Services", "Software"),
  },
];
const form = formOf("purchase-request", "Purchase request", attributes);
form.schema.fields.push({
  slug: "reason",
  label: "Reason for the purchase",
  type: "text",
  // Asked as a paragraph, the one field a requester explains in (authoring A22).
  multiline: true,
  required: true,
  description: "This is the justification. A justification document is optional.",
});

export const purchaseRequestTemplate = {
  name: "purchase-request",
  title: "Purchase request",
  description,
  object: {
    ...objectOf("Purchase request", "Purchase requests", "purchase-request", attributes),
    namedBy: "item",
  },
  roles: {
    Requester: ["project.read", "project.write", "project.assignments.complete", "project.export"],
    Finance: builtinRoles.Contributor,
    Legal: builtinRoles.Contributor,
    Approver: builtinRoles.Contributor,
  },
  // A vendor sends its quote, as Ramp's and Coupa's supplier portals take one; the justification
  // and the budget are the Organization's own (final review ET-10).
  documentTypes: [
    { slug: "quote", name: "Quote", outside: true },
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
  form,
  process: { slug: "purchase-request", definition: purchaseRequest },
} satisfies Template;
