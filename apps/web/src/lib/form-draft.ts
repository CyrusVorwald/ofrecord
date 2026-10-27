import type { FormField, FormSchema } from "@ofrecord/schemas";
import { slugOf } from "@ofrecord/schemas/slug";
import { ApiError } from "./api";
import { startingCurrency } from "./format";

// A form's draft, changed only by these functions, so a schema loaded and saved unchanged is what
// was read (docs/client-architecture.md, Forms). A field is found by its slug: a saved field's never
// changes, and a new one's, `new_1`, `new_2`, …, which no saved slug is, stands in until the save
// names it from its label.

export type Field = FormField;
/** The fields a field's type keeps of its own: a choice's options, a currency's code. */
export const ownTo: Record<string, keyof Field> = {
  select: "options",
  multi_select: "options",
  currency: "currency",
};

const standingIn = /^new_\d+$/;

/** A key from a name as `slugOf` makes one, its words joined by underscores, as fields' and attributes' are. */
export const underscoreSlug = (name: string, fallback: string) =>
  slugOf(name, fallback).replaceAll("-", "_");

/** A slug from `label`, its words joined by underscores, numbered from 2 past `taken` and the stand-ins. */
function mintFieldSlug(label: string, taken: ReadonlySet<string>): string {
  const base = underscoreSlug(label, "field");
  let slug = base;
  for (let n = 2; taken.has(slug) || standingIn.test(slug); n++) slug = `${base}_${n}`;
  return slug;
}

/** The first stand-in slug neither `schema` nor `saved` holds. */
export function standIn(schema: FormSchema, saved: ReadonlySet<string>): string {
  let n = 1;
  while (saved.has(`new_${n}`) || schema.fields.some((f) => f.slug === `new_${n}`)) n++;
  return `new_${n}`;
}

/**
 * The kinds of question a field asks, in the order Add field offers them, as Tally's and Typeform's
 * insert menus name them (authoring A23): each a field type, a paragraph a text field asked on
 * several lines (A22).
 */
export const fieldKinds = [
  { key: "short", label: "Short answer", type: "text" },
  { key: "paragraph", label: "Paragraph", type: "text", multiline: true },
  { key: "number", label: "Number", type: "number" },
  { key: "currency", label: "Money", type: "currency" },
  { key: "date", label: "Date", type: "date" },
  { key: "timestamp", label: "Date and time", type: "timestamp" },
  { key: "checkbox", label: "Yes or no", type: "checkbox" },
  { key: "select", label: "One choice", type: "select" },
  { key: "multi_select", label: "Several choices", type: "multi_select" },
  { key: "email", label: "Email", type: "email" },
  { key: "phone", label: "Phone", type: "phone" },
  { key: "record_reference", label: "Record", type: "record_reference" },
] as const satisfies readonly {
  key: string;
  label: string;
  type: Field["type"];
  multiline?: true;
}[];
export type FieldKind = (typeof fieldKinds)[number];

/** A field's kind as Add field and its card name it. */
export const kindOfField = (field: Pick<Field, "type" | "multiline">): FieldKind =>
  (field.multiline
    ? fieldKinds[1]
    : fieldKinds.find((k) => k.type === field.type && !("multiline" in k))) ?? fieldKinds[0];

/** The draft with a new field of `kind` at its end, its label to type (authoring A23). */
export const addField = (
  schema: FormSchema,
  slug: string,
  kind: FieldKind = fieldKinds[0],
  /** What a Money field starts in: the organization's, as `startingCurrency` guesses it. */
  currency?: string,
): FormSchema => ({
  ...schema,
  fields: [
    ...schema.fields,
    patchedField(
      { slug, label: "", type: "text" },
      { type: kind.type, ...("multiline" in kind ? { multiline: true } : {}) },
      currency,
    ),
  ],
});

/** An optional value an edit empties is no value: "", false, or undefined. */
const emptied = (value: unknown) => value === undefined || value === "" || value === false;

/**
 * `field` with `patch` over it: an optional value emptied is deleted, and a new type drops the
 * fields the old one kept and the attribute it saved to, which no longer takes its values.
 */
function patchedField(
  field: Field,
  patch: Partial<Field>,
  currency = startingCurrency(null),
): Field {
  const out: Record<string, unknown> = { ...field, ...patch };
  if (patch.type && patch.type !== field.type) {
    delete out.attribute;
    const own = ownTo[field.type];
    if (own && own !== ownTo[patch.type]) delete out[own];
    if (patch.type === "currency" && !out.currency) out.currency = currency;
    if (patch.type !== "text") delete out.multiline;
  }
  for (const [key, value] of Object.entries(out)) if (emptied(value)) delete out[key];
  return { ...out, label: out.label ?? "" } as Field;
}

export const updateField = (
  schema: FormSchema,
  slug: string,
  patch: Partial<Field>,
  currency?: string,
): FormSchema => ({
  ...schema,
  fields: schema.fields.map((f) => (f.slug === slug ? patchedField(f, patch, currency) : f)),
});

export function moveField(schema: FormSchema, slug: string, delta: -1 | 1): FormSchema {
  const i = schema.fields.findIndex((f) => f.slug === slug);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= schema.fields.length) return schema;
  const fields = [...schema.fields];
  [fields[i], fields[j]] = [fields[j] as Field, fields[i] as Field];
  return { ...schema, fields };
}

export const removeField = (schema: FormSchema, slug: string): FormSchema => ({
  ...schema,
  fields: schema.fields.filter((f) => f.slug !== slug),
});

/** The schema as saved: each field not in `saved`, every slug a version has held, named from its label. */
export function savedSchema(schema: FormSchema, saved: ReadonlySet<string>): FormSchema {
  const taken = new Set(saved);
  return {
    ...schema,
    fields: schema.fields.map((f) => {
      if (saved.has(f.slug)) return f;
      const slug = mintFieldSlug(f.label, taken);
      taken.add(slug);
      return { ...f, slug };
    }),
  };
}

/** A 400's problems: each field's by its index and field, an option's place, and the rest. */
export interface FormProblems {
  fields: Record<number, Record<string, string>>;
  /** The place of the option a field's options problem names, by the field's index. */
  options: Record<number, number>;
  other: string[];
}

/**
 * Where a 400 from saving a schema puts each issue (`schema.fields.<i>.<field>`); a slug's shows
 * at the label it follows. Null for any other answer.
 */
export function problemsOfForm(error: unknown): FormProblems | null {
  if (!(error instanceof ApiError) || error.status !== 400) return null;
  const out: FormProblems = { fields: {}, options: {}, other: [] };
  for (const { path, message } of error.issues ?? []) {
    const [root, list, index, field, option] = path;
    if (root !== "schema" || list !== "fields" || typeof index !== "number" || !field) {
      out.other.push(message);
      continue;
    }
    const at = field === "slug" ? "label" : String(field);
    out.fields[index] = { [at]: message, ...out.fields[index] };
    if (at === "options" && typeof option === "number") out.options[index] = option;
  }
  return out;
}
