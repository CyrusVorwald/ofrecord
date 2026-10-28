import { z } from "zod";
import type { ApiVersion } from "./api-versions.ts";
import { minorUnits } from "./currency.ts";
import type { Issue } from "./envelope.ts";
import { type FormField, type FormSchema, SelectOptions } from "./form.ts";
import { currencyCode, instant, isoDate } from "./inputs.ts";
import { addressParts } from "./lists.ts";
import { addressOf, isEmailAddress, isPhoneNumber, valueFlaw } from "./value-flaws.ts";

/**
 * How a value of each Attribute type is checked before it is stored (docs/data-model.md, Attribute
 * types), and a Form's values against its fields: the one check the server stores by and the
 * browser checks a form by before sending it (owner, 24 October), so a required field left empty
 * or an amount mistyped shows at once, worded as the server words it.
 */

/** What a type needs to check a value: the field's name for messages and its configuration. */
export interface TypedField {
  name: string;
  type: string;
  config: Record<string, unknown>;
}

/**
 * How a check reads email and phone values: `strict` (API version 2026-10-21, records-lists 5.2)
 * judges them; `lenient` stores any text, as 2026-10-11 did, for a caller pinned to it and for an
 * import's Undo putting back a value stored before the check.
 */
export interface CheckOptions {
  contacts?: "strict" | "lenient";
}

/**
 * The API version email and phone values are checked from (records-lists 5.2): a caller pinned
 * earlier stores any text there, by design, as a version pin keeps the rules it was written
 * against (ADR 0015, section 2).
 */
export const contactChecksSince: ApiVersion = "2026-10-21";

/** A value as it is stored, or the one problem with it. */
export type Checked = { ok: true; value: unknown } | { ok: false; message: string };

const stored = (value: unknown): Checked => ({ ok: true, value });
const problem = (message: string): Checked => ({ ok: false, message });
const bad = (field: TypedField, what: string) => problem(`${field.name} must be ${what}.`);

/**
 * The most digits an amount holds. The engine compares an amount as a double, and every decimal of
 * at most 15 significant digits converts to one and back unchanged, so no two amounts that differ
 * as written compare equal and no threshold is crossed by rounding.
 */
const AMOUNT_DIGITS = 15;

/** The options an Attribute's configuration names; none when it names none it can read. */
export const optionsOf = (config: Record<string, unknown>): z.infer<typeof SelectOptions> => {
  const parsed = SelectOptions.safeParse(config.options ?? []);
  return parsed.success ? parsed.data : [];
};

/** A rating's maximum: its configuration's, else 5. */
export const ratingMax = (config: Record<string, unknown>) =>
  typeof config.max === "number" ? config.max : 5;

/** A value's parts the data model names (docs/data-model.md, Attribute types), since values are kept for good. */
const only = (value: object, parts: readonly string[]) =>
  Object.fromEntries(Object.entries(value).filter(([part]) => parts.includes(part)));
const phoneParts = ["e164", "raw"];
const locationParts = [...addressParts, "lat", "lng"];

function text(value: unknown, field: TypedField): Checked {
  if (typeof value !== "string") return bad(field, "text");
  // A text value is a fact; a longer text is a document (DECISIONS.md).
  if (value.length > 10_000) return problem(`${field.name} is at most 10,000 characters.`);
  return stored(value);
}

/** An amount's currency, the field's own where it names one; null when it is fine. */
function currencyProblem(currency: unknown, field: TypedField): Checked | null {
  if (typeof currency !== "string" || !currencyCode.safeParse(currency).success)
    return problem(`${field.name} needs a three-letter currency code.`);
  const named = field.config.currency;
  return typeof named === "string" && currency !== named
    ? bad(field, `an amount in ${named}`)
    : null;
}

/** An amount, stored as typed less grouping commas and leading zeros: "01,250.5" is "1250.5". */
function currency(value: unknown, field: TypedField): Checked {
  const { amount, currency } = (value ?? {}) as { amount?: unknown; currency?: unknown };
  const wrong = currencyProblem(currency, field);
  if (wrong) return wrong;
  const code = currency as string;
  const typed = typeof amount === "string" ? amount.trim() : "";
  const [, sign, whole, fraction = ""] =
    /^(-?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(typed) ?? [];
  if (whole === undefined) {
    return typed.includes(",") && /^-?\d+(\.\d+)?$/.test(typed.replaceAll(",", ""))
      ? problem(`${field.name} may have a comma only before each group of three digits.`)
      : bad(field, "a number, such as 30,000.00");
  }
  const digits = whole.replaceAll(",", "").replace(/^0+(?=\d)/, "");
  if (sign && /[1-9]/.test(digits + fraction)) return problem(`${field.name} cannot be negative.`);
  if (digits.length + fraction.length > AMOUNT_DIGITS)
    return problem(`${field.name} may have at most ${AMOUNT_DIGITS} digits.`);
  const places = minorUnits(code);
  if (fraction.length > places)
    return problem(
      places === 0
        ? `${field.name} may have no decimal places in ${code}.`
        : `${field.name} may have at most ${places} decimal places in ${code}.`,
    );
  return stored({ amount: fraction ? `${digits}.${fraction}` : digits, currency: code });
}

function select(value: unknown, field: TypedField): Checked {
  const id = (value as { option_id?: unknown } | null)?.option_id;
  if (typeof id !== "string" || !optionsOf(field.config).some((o) => o.id === id))
    return bad(field, "one of its options");
  return stored({ option_id: id });
}

const reference =
  (key: "record_id" | "actor_id", what: string) =>
  (value: unknown, field: TypedField): Checked => {
    const id = (value as Record<string, unknown> | null)?.[key];
    return typeof id === "string" ? stored({ [key]: id }) : bad(field, what);
  };

/** Every Attribute type's check of one element, by name; adding a type is one entry here. */
export const valueChecks = {
  text,
  // An address or a number is judged where every value is (records-lists 5.2): a record's edit, a
  // form's answer, and an import's row read the same sentence.
  // Stored as the address alone, trimmed: "Jane Doe <jane@example.org>" is "jane@example.org".
  email(value, field, opts = {}) {
    const checked = text(value, field);
    if (!checked.ok || opts.contacts === "lenient") return checked;
    if (isEmailAddress(value as string)) return stored(addressOf(value as string));
    return bad(field, "an email address, such as name@example.org");
  },
  phone(value, field, opts = {}) {
    const said =
      typeof value === "string"
        ? value
        : value && typeof value === "object"
          ? (value as { e164?: unknown }).e164
          : undefined;
    const lenient = opts.contacts === "lenient";
    if (typeof said !== "string" || (!lenient && !isPhoneNumber(said)))
      return bad(field, "a phone number, such as +1 202 555 0143");
    if (typeof value !== "string") return stored(only(value as object, phoneParts));
    return stored(lenient ? value : value.trim());
  },
  number(value, field) {
    return typeof value === "number" && Number.isFinite(value)
      ? stored(value)
      : bad(field, "a number");
  },
  rating(value, field) {
    const max = ratingMax(field.config);
    return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max
      ? stored(value)
      : bad(field, `a whole number up to ${max}`);
  },
  currency,
  date(value, field) {
    return typeof value === "string" && isoDate.safeParse(value).success
      ? stored(value)
      : bad(field, "a date");
  },
  timestamp(value, field) {
    return typeof value === "string" && instant.safeParse(value).success
      ? stored(value)
      : bad(field, "a time");
  },
  checkbox(value, field) {
    return typeof value === "boolean" ? stored(value) : bad(field, "yes or no");
  },
  select,
  multi_select: select,
  location(value, field) {
    return value && typeof value === "object"
      ? stored(only(value, locationParts))
      : bad(field, "an address");
  },
  record_reference: reference("record_id", "a record"),
  actor_reference: reference("actor_id", "a person"),
} satisfies Record<string, (value: unknown, field: TypedField, opts?: CheckOptions) => Checked>;

export type ValueTypeName = keyof typeof valueChecks;

/** One element of a value, checked by its field's type. */
export function checkElement(field: TypedField, value: unknown, opts: CheckOptions = {}): Checked {
  const check = (
    valueChecks as Record<string, (v: unknown, f: TypedField, o?: CheckOptions) => Checked>
  )[field.type];
  return check ? check(value, field, opts) : bad(field, "a supported value");
}

/** No answer: nothing, blank text, no option chosen, or an amount without one. */
export const isEmptyAnswer = (v: unknown, type: string): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0) ||
  (type === "currency" &&
    typeof v === "object" &&
    isEmptyAnswer((v as { amount?: unknown }).amount, ""));

/** A Form field checks its values by the same type rules as an Attribute, its currency in its configuration. */
const typed = (f: FormField): TypedField => ({
  name: f.label,
  type: f.type,
  config: { options: f.options ?? [], currency: f.currency },
});

/** A field's value as stored, or its problem; nothing for an empty one the form does not require. */
function checkField(f: FormField, v: unknown, opts: CheckOptions): Checked | null {
  if (isEmptyAnswer(v, f.type)) return f.required ? problem(`${f.label} is required.`) : null;
  if (f.type !== "multi_select") return checkElement(typed(f), v, opts);
  if (!Array.isArray(v)) return problem(`${f.label} takes a list of options.`);
  const out: unknown[] = [];
  for (const e of v) {
    const checked = checkElement(typed(f), e);
    if (!checked.ok) return checked;
    out.push(checked.value);
  }
  return stored(out);
}

/**
 * Values against a Form schema, every field checked: required fields present, each value of its
 * field's type. Answers the values as stored and each field's problem at `[prefix, slug]`, in the
 * form's order, then any value for a field the form lacks.
 */
export function checkFormValues(
  schema: Pick<FormSchema, "fields">,
  values: Record<string, unknown>,
  prefix: string,
  opts: CheckOptions = {},
): { values: Record<string, unknown>; issues: Issue[] } {
  const out: Record<string, unknown> = {};
  const issues: Issue[] = [];
  for (const f of schema.fields) {
    const checked = checkField(f, values[f.slug], opts);
    if (checked && !checked.ok) issues.push({ path: [prefix, f.slug], message: checked.message });
    else if (checked) out[f.slug] = checked.value;
  }
  const slugs = new Set(schema.fields.map((f) => f.slug));
  for (const key of Object.keys(values)) {
    if (!slugs.has(key))
      issues.push({ path: [prefix, key], message: `The form has no field named ${key}.` });
  }
  return { values: out, issues };
}

/**
 * A Form's values as a schema of their own, which a form in the browser checks its answers by
 * beside its write's contract: the same `checkFormValues` the server stores them by.
 */
export const formValuesSchema = (schema: Pick<FormSchema, "fields">) =>
  z.record(z.string(), z.unknown()).transform((values, ctx) => {
    const checked = checkFormValues(schema, values, "");
    for (const issue of checked.issues)
      ctx.addIssue({ code: "custom", path: issue.path.slice(1), message: issue.message });
    return checked.values;
  });

/** An Attribute as a value check reads it: its name, type, configuration, and whether it is required and several. */
export interface CheckedAttribute extends TypedField {
  slug: string;
  is_required: boolean;
  is_multi_value: boolean;
  archived_at: Date | string | null;
}

/**
 * The elements to store for one Attribute: a list for a multi-value Attribute, else one element or
 * none. Blank text is no value, so it is never stored.
 */
export function checkAttributeValue(
  a: CheckedAttribute,
  value: unknown,
  opts: CheckOptions = {},
): { ok: true; value: unknown[] } | { ok: false; message: string } {
  if (a.is_multi_value && value != null && !Array.isArray(value))
    return problem(`${a.name} takes a list of values.`) as { ok: false; message: string };
  const given: unknown[] = value == null ? [] : a.is_multi_value ? (value as unknown[]) : [value];
  const out: unknown[] = [];
  for (const v of given) {
    if (typeof v === "string" && v.trim() === "") continue;
    const checked = checkElement(a, v, opts);
    if (!checked.ok) return checked;
    out.push(checked.value);
  }
  if (a.is_required && out.length === 0) return { ok: false, message: `${a.name} is required.` };
  return { ok: true, value: out };
}

/**
 * Every problem with a Record's values a check of the values alone finds, each at
 * `["values", slug]`: an Attribute not named or archived, a value refused, or, where required,
 * missing; for a new Record and not a `partial` change, a required Attribute given no value.
 */
export function recordValueIssues(
  attributes: readonly CheckedAttribute[],
  values: Readonly<Record<string, unknown>>,
  { partial = false, ...opts }: { partial?: boolean } & CheckOptions = {},
): Issue[] {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const required = partial
    ? []
    : attributes.filter((a) => a.is_required && !a.archived_at).map((a) => a.slug);
  const issues: Issue[] = [];
  for (const slug of new Set([...Object.keys(values), ...required])) {
    const message = attributeProblem(bySlug.get(slug), slug, values[slug], opts);
    if (message) issues.push({ path: ["values", slug], message });
  }
  return issues;
}

/** The problem with one named value, or null: no such Attribute, archived, or its value refused. */
export function attributeProblem(
  a: CheckedAttribute | undefined,
  slug: string,
  value: unknown,
  opts: CheckOptions = {},
): string | null {
  if (!a) return `There is no attribute named ${slug}.`;
  if (a.archived_at) return `${a.name} is archived.`;
  const checked = checkAttributeValue(a, value, opts);
  return checked.ok ? null : checked.message;
}

/**
 * The defaults a new Record leaves out because the check refuses them (review R2-N8): each
 * Attribute's key and why, as `create-record` tells its caller and the web app says in a sentence.
 */
export function defaultsLeftOut<
  A extends {
    slug: string;
    name?: string;
    type?: string;
    archived_at: Date | string | null;
    default_value: unknown;
  },
>(
  attributes: readonly A[],
  values: Readonly<Record<string, unknown>>,
  opts: CheckOptions = {},
): { attribute: string; why: string }[] {
  if (opts.contacts === "lenient") return [];
  return attributes.flatMap((a) => {
    if (a.archived_at || a.default_value == null || values[a.slug] != null || !a.type) return [];
    const flaw = valueFlaw(a.type, a.default_value);
    return flaw
      ? [{ attribute: a.slug, why: `The default of ${a.name ?? a.slug} is ${flaw.toLowerCase()}.` }]
      : [];
  });
}

/**
 * A new Record's values, each Attribute not archived and given none taking its default. A default
 * its own check refuses, set before the check (an email default that is no address), is left out,
 * so it never blocks a create; the Attributes page marks it (review S1).
 */
export function withDefaults<
  A extends {
    slug: string;
    type?: string;
    archived_at: Date | string | null;
    default_value: unknown;
  },
>(
  attributes: readonly A[],
  values: Readonly<Record<string, unknown>>,
  opts: CheckOptions = {},
): Record<string, unknown> {
  const out = { ...values };
  for (const a of attributes) {
    if (a.archived_at || a.default_value == null || out[a.slug] != null) continue;
    if (opts.contacts !== "lenient" && a.type && valueFlaw(a.type, a.default_value)) continue;
    out[a.slug] = a.default_value;
  }
  return out;
}
