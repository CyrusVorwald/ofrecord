import type { ConditionSpec, FormSchema, Outcome, ProcessDefinition } from "@ofrecord/schemas";
import { builtinRoles } from "../permissions.ts";
import type { ObjectSeed } from "../records/index.ts";
import type { Template } from "./index.ts";
import texts from "./subrecipient-policies.json" with { type: "json" };

/**
 * What the Subaward monitoring and Single audit follow-up templates share
 * (docs/subrecipient-monitoring-plan.md): the program office's Roles, the eleven document types,
 * the Policies, and the Attributes both Objects carry. Each template installs the parts it names,
 * and `installTemplate` reuses those the Organization already has, so both enable into one Project.
 */

/**
 * Every Role is a Contributor. The Subrecipient liaison reads every Case, not only those it
 * started, since it owns the Conditions on Cases the grants manager starts, and a pool asks only
 * those who can read the Case. A `plannableBy` Role needs only to be held (engine `mayPlan`,
 * evaluate/actions.ts:24-26), and a Condition's verifier decides its acknowledgement as any
 * eligible person with `project.assignments.complete` does (`decideRefusal`, actions.ts:83-94).
 */
const roles = {
  "Subrecipient liaison": builtinRoles.Contributor,
  "Grants manager": builtinRoles.Contributor,
  "Program officer": builtinRoles.Contributor,
  "Finance director": builtinRoles.Contributor,
} as const;

const documentTypes = [
  { slug: "subaward-agreement", name: "Subaward agreement" },
  { slug: "risk-assessment-memo", name: "Risk assessment memo" },
  { slug: "sam-exclusion-record", name: "SAM.gov exclusion record" },
  { slug: "financial-report", name: "Financial report" },
  { slug: "performance-report", name: "Performance report" },
  { slug: "desk-review-checklist", name: "Desk review checklist" },
  { slug: "site-visit-report", name: "Site visit report" },
  { slug: "notice-of-specific-conditions", name: "Notice of specific conditions" },
  { slug: "notice-to-federal-agency", name: "Notice to the Federal agency" },
  { slug: "single-audit-reporting-package", name: "Single audit reporting package" },
  { slug: "management-decision-letter", name: "Management decision letter" },
];

/** The pass-through's own Policy, cited wherever the regulation leaves the choice to it. */
export const procedures = "subrecipient-monitoring-procedures";

/**
 * One Policy per paragraph a Requirement rests on, named by its citation, with the text of 2 CFR
 * as revised on 1 October 2024 (eCFR, unchanged since), and the procedures' placeholder text.
 */
const policies = Object.entries(texts).map(([slug, { name, text }]) => ({
  slug,
  name,
  text,
  effectiveFrom: "2024-10-01",
}));

/** The Roles a template names, and the document types and Policies its definition asks for and cites. */
export function installs(d: ProcessDefinition, names: (keyof typeof roles)[]) {
  const cited = new Set([...d.requirements, ...(d.tables ?? [])].flatMap((x) => x.cites ?? []));
  const asked = new Set(
    d.requirements.flatMap((r) => r.requires?.documents ?? []).map((e) => e.type),
  );
  return {
    roles: Object.fromEntries(names.map((name) => [name, roles[name]])),
    documentTypes: documentTypes.filter((t) => asked.has(t.slug)),
    policies: policies.filter((p) => cited.has(p.slug)),
  };
}

export const any = { any: true } as const;
/** A review's Outcome where it names none of its own. */
export const accept: Outcome[] = [{ name: "Accept", effect: "satisfies" }];
export const grantsManager = { role: "Grants manager" };
export const financeDirector = { role: "Finance director" };
export const ids = (list: { id: string }[]) => list.map((r) => r.id);

/** Corrective action the Subrecipient liaison provides and `verifier` confirms, holding the end of the case. */
export const correctiveAction = (text: string, verifier: string): ConditionSpec => ({
  text,
  owner: { role: "Subrecipient liaison" },
  requires: { evidence: { min: 1 } },
  verifier: { role: verifier },
  blocks: { closure: true },
});

/** A choice's options from their labels, each id the label in lowercase, as a sentence says it. */
export const options = (...labels: string[]) =>
  labels.map((label) => ({ id: label.toLowerCase(), label }));
export const yesNo = options("Yes", "No");

/**
 * An Attribute of a template's Object, with how the intake Form asks for it: by `label` where the
 * regulation names it otherwise, with a `description`, or not at all when `asked` is false.
 */
export interface Fact {
  slug: string;
  name: string;
  type: "text" | "date" | "currency" | "select" | "record_reference";
  required?: boolean;
  options?: { id: string; label: string }[];
  label?: string;
  description?: string;
  asked?: false;
}

/** The facts both Objects carry: the subrecipient, a Party Record by the Party Object's slug, and its entity type. */
export const subrecipient: Fact = {
  slug: "party",
  name: "Subrecipient",
  type: "record_reference",
  required: true,
};
export const entityType = (required: boolean): Fact => ({
  slug: "entity_type",
  name: "Entity type",
  type: "select",
  required,
  options: options("Nonprofit", "Government", "Tribe", "Higher education", "For-profit"),
});

const usd = { currency: "USD" };
const configOf = (f: Fact) =>
  f.options ? { config: { options: f.options } } : f.type === "currency" ? { config: usd } : {};

export const objectOf = (
  name: string,
  pluralName: string,
  slug: string,
  facts: Fact[],
): ObjectSeed => ({
  name,
  pluralName,
  slug,
  attributes: facts.map((f) => ({
    slug: f.slug,
    name: f.name,
    type: f.type,
    ...(f.required ? { required: true } : {}),
    ...configOf(f),
    ...(f.type === "record_reference" ? { objectSlug: "party" } : {}),
  })),
});

const fieldOf = (f: Fact): FormSchema["fields"][number] => ({
  slug: f.slug,
  label: f.label ?? f.name,
  type: f.type,
  ...(f.required ? { required: true } : {}),
  ...(f.description ? { description: f.description } : {}),
  ...(f.options ? { options: f.options } : {}),
  ...(f.type === "currency" ? usd : {}),
  attribute: f.slug,
});

/** The intake Form: a field for each fact it asks for, saving to its Attribute. */
export const formOf = (slug: string, name: string, facts: Fact[]): Template["form"] => ({
  slug,
  name,
  schema: { schemaVersion: 1, fields: facts.filter((f) => f.asked !== false).map(fieldOf) },
});
