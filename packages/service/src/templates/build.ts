import type { Check, FormSchema, Requirement } from "@ofrecord/schemas";
import type { ObjectSeed } from "../records/index.ts";
import { PARTY } from "../records/party.ts";

/**
 * What every template is built with (quality service H-10): a Requirement any one eligible person
 * satisfies, a Check that advises, a choice's options, and the Object and intake Form a template's
 * facts make. Each template's own parts stay in its file; subrecipient.ts holds the two subrecipient
 * templates' shared parts.
 */

const any = { any: true } as const;

/** A Requirement any one eligible person satisfies: a review unless it says otherwise. */
export const work = (
  r: Omit<Requirement, "kind" | "satisfiedBy"> & Partial<Pick<Requirement, "kind">>,
): Requirement => ({ kind: "review", satisfiedBy: any, ...r });

/** A Check that advises, reading its document type's file unless it names what it reads. */
export const advises = (
  type: string,
  check: Omit<Check, "setting" | "reads"> & Partial<Pick<Check, "reads">>,
): Check => ({ reads: [{ document: type }], setting: "advise", ...check });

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
    ...(f.type === "record_reference" ? { objectSlug: PARTY.slug } : {}),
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
): { slug: string; name: string; schema: FormSchema } => ({
  slug,
  name,
  schema: { schemaVersion: 1, fields: facts.filter((f) => f.asked !== false).map(fieldOf) },
});
