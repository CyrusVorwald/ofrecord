import type { Check, ProcessDefinition } from "@ofrecord/schemas";
import type { Actor, CheckEnvironment, FormReference, References } from "../state.ts";
import { purchaseRequest, references } from "./purchase-request.ts";

/** A Check that reads the quote and advises, with `patch` over it. */
export const check = (id: string, name: string, patch: Partial<Check> = {}): Check => ({
  id,
  name,
  question: "Does the quote name the vendor?",
  answer: { type: "yes_no" },
  reads: [{ document: "quote" }],
  setting: "advise",
  ...patch,
});

/** The purchase request with Checks on Forms, document types, and Requirements by id. */
export function withChecks(
  at: {
    forms?: ProcessDefinition["forms"];
    documentTypes?: ProcessDefinition["documentTypes"];
    requirements?: Record<string, Check[]>;
  },
  base: ProcessDefinition = purchaseRequest,
): ProcessDefinition {
  return {
    ...base,
    requirements: base.requirements.map((r) => {
      const checks = at.requirements?.[r.id];
      return checks ? { ...r, checks } : r;
    }),
    ...(at.forms ? { forms: at.forms } : {}),
    ...(at.documentTypes ? { documentTypes: at.documentTypes } : {}),
  };
}

const formFields: FormReference[] = [
  {
    slug: "purchase-request",
    name: "Purchase request form",
    fields: [
      { slug: "vendor", label: "Vendor name", type: "text", attribute: "vendor" },
      { slug: "total", label: "Total", type: "currency", attribute: "amount" },
      { slug: "needed_by", label: "Needed by", type: "date" },
      { slug: "units", label: "Units", type: "number" },
    ],
  },
  {
    slug: "supplier",
    name: "Supplier form",
    fields: [{ slug: "tax_id", label: "Tax id", type: "text" }],
  },
];

/** A deployment whose adapter gives every answer type with confidence, at a ceiling of decide. */
export const environment = (patch: Partial<CheckEnvironment> = {}): CheckEnvironment => ({
  ceiling: "decide",
  model: {
    answerTypes: ["yes_no", "choice", "score", "value"],
    reportsConfidence: true,
  },
  current: {},
  figures: {},
  ...patch,
});

/** The purchase request's references with both Forms' fields and, when given, a deployment. */
export const checkReferences = (checks?: CheckEnvironment): References => ({
  ...references,
  forms: ["purchase-request", "supplier"],
  formFields,
  ...(checks ? { checks } : {}),
});

/** The Actor every Check decides as. */
export const checkActor: Actor = {
  id: "check",
  kind: "check",
  permissions: ["project.assignments.complete"],
};
