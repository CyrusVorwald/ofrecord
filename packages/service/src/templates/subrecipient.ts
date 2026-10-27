import type {
  Check,
  ConditionSpec,
  FormSchema,
  Outcome,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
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
 * Every Role is a Contributor. A `plannableBy` Role needs only to be held (engine `mayPlan`), and a
 * Condition's verifier decides its acknowledgement as any eligible person with
 * `project.assignments.complete` does. The subrecipient holds no Role: its invited people act by link.
 */
const roles = {
  "Grants manager": builtinRoles.Contributor,
  "Program officer": builtinRoles.Contributor,
  "Finance director": builtinRoles.Contributor,
} as const;

/**
 * The document types; those only the pass-through holds are marked `outside: false`, so an outside
 * participant's page never offers them, every other one an outside party may send (wave 7, ET-10;
 * review B2: a type is the outside party's unless marked otherwise).
 */
const documentTypes: { slug: string; name: string; outside?: boolean }[] = [
  { slug: "subaward-agreement", name: "Subaward agreement", outside: false },
  { slug: "risk-assessment-memo", name: "Risk assessment memo", outside: false },
  { slug: "sam-exclusion-record", name: "SAM.gov exclusion record", outside: false },
  { slug: "financial-report", name: "Financial report" },
  { slug: "performance-report", name: "Performance report" },
  { slug: "desk-review-checklist", name: "Desk review checklist", outside: false },
  { slug: "site-visit-report", name: "Site visit report", outside: false },
  { slug: "notice-of-specific-conditions", name: "Notice of specific conditions", outside: false },
  { slug: "notice-to-federal-agency", name: "Notice to the Federal agency", outside: false },
  { slug: "single-audit-reporting-package", name: "Single audit reporting package" },
  { slug: "management-decision-letter", name: "Management decision letter", outside: false },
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

const any = { any: true } as const;
/** A review's Outcome where it names none of its own. */
export const accept: Outcome[] = [{ name: "Accept", effect: "satisfies" }];
const grantsManager = { role: "Grants manager" };
export const financeDirector = { role: "Finance director" };
/** The people invited for the Party the Subrecipient Attribute names (docs/external-participants-plan.md). */
export const subrecipientPeople = { partyAttribute: "party" };
export const ids = (list: { id: string }[]) => list.map((r) => r.id);
/** A Check that advises, reading its document type's file unless it names what it reads. */
export const advises = (
  type: string,
  check: Omit<Check, "setting" | "reads"> & Partial<Pick<Check, "reads">>,
): Check => ({ reads: [{ document: type }], setting: "advise", ...check });
/** A Requirement any one eligible person satisfies: a grants manager's review unless it says otherwise. */
export const work = (
  r: Omit<Requirement, "kind" | "satisfiedBy" | "assignment"> &
    Partial<Pick<Requirement, "kind" | "assignment">>,
): Requirement => ({ kind: "review", satisfiedBy: any, assignment: grantsManager, ...r });

/** What is overdue asks the grants manager 14 days on, who chases it or records what came on paper. */
export const chased = { afterHours: 14 * 24, to: grantsManager };

/**
 * Corrective action the subrecipient's people provide within 30 days and `verifier` confirms,
 * holding the end of the case; overdue, it is chased.
 */
export const correctiveAction = (text: string, verifier: string): ConditionSpec => ({
  text,
  owner: subrecipientPeople,
  requires: { evidence: { min: 1 } },
  verifier: { role: verifier },
  blocks: { closure: true },
  deadlineDays: 30,
  escalation: chased,
});

/** A choice's options from their labels, each id the label in lowercase, as a sentence says it. */
export const options = (...labels: string[]) =>
  labels.map((label) => ({ id: label.toLowerCase(), label }));
export const yesNo = options("Yes", "No");

/**
 * An Attribute of a template's Object, with how the intake Form asks for it: by `label` where the
 * regulation names it otherwise, with a `description`, or not at all when `asked` is false.
 */
export interface TemplateAttribute {
  slug: string;
  name: string;
  type: "text" | "date" | "currency" | "select" | "record_reference" | "checkbox";
  required?: boolean;
  options?: { id: string; label: string }[];
  label?: string;
  description?: string;
  asked?: false;
}

/** The facts both Objects carry: the subrecipient, a Party Record by the Party Object's slug, and its entity type. */
export const subrecipient: TemplateAttribute = {
  slug: "party",
  name: "Subrecipient",
  type: "record_reference",
  required: true,
};
export const entityType = (required: boolean): TemplateAttribute => ({
  slug: "entity_type",
  name: "Entity type",
  type: "select",
  required,
  options: options("Nonprofit", "Government", "Tribe", "Higher education", "For-profit"),
});

const usd = { currency: "USD" };
const configOf = (f: TemplateAttribute) =>
  f.options ? { config: { options: f.options } } : f.type === "currency" ? { config: usd } : {};

export const objectOf = (
  name: string,
  pluralName: string,
  slug: string,
  facts: TemplateAttribute[],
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

const fieldOf = (f: TemplateAttribute): FormSchema["fields"][number] => ({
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
export const formOf = (
  slug: string,
  name: string,
  facts: TemplateAttribute[],
): Template["form"] => ({
  slug,
  name,
  schema: { schemaVersion: 1, fields: facts.filter((f) => f.asked !== false).map(fieldOf) },
});
