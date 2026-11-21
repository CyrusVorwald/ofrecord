import { z } from "zod";
import { minorUnits } from "./currency.ts";
import type { Issue } from "./envelope.ts";
import { type FormField, type FormSchema, SelectOptions, StoredOptions } from "./form.ts";
import { currencyCode, instant, isoDate, rowId } from "./inputs.ts";
import { type AttributeTypeName, addressParts } from "./lists.ts";

/**
 * How a value of each Attribute type is checked before it is stored (docs/data-model.md, Attribute
 * types), and a Form's values against its fields: the one check the server stores by and the
 * browser checks a form by before sending it (owner, 24 October), so a required field left empty
 * or an amount mistyped shows at once, worded as the server words it.
 */

/**
 * The local part as WHATWG's valid email address reads it (html.spec.whatwg.org, "valid e-mail
 * address"), RFC 5322's atext and dots, with letters of any script, as an address in another
 * language is written (review S1).
 */
const LOCAL = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`{|}~.-]+$/u;
/** One label of a domain: letters of any script (an IDN) or punycode, digits, and inner hyphens. */
const LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]{0,61}[\p{L}\p{N}\p{M}])?$/u;
/** The last label: a name of letters, or punycode (`xn--p1ai`), never digits alone. */
const TOP = /^(?:[\p{L}\p{M}]{2,63}|xn--[a-z0-9-]{1,59})$/iu;

/**
 * An address as a mail program exports a contact, "Jane Doe <jane@example.org>", read down to the
 * address; anything else as it is, trimmed.
 */
export function addressOf(text: string): string {
  const said = text.normalize("NFC").trim();
  const named = /<([^<>]+)>\s*$/.exec(said);
  return (named?.[1] ?? said).trim();
}

/**
 * An address as people write one: a local part, an @, and a domain of at least two labels whose
 * last is a name or punycode, at most 320 characters; read after `addressOf`.
 */
export function isEmailAddress(text: string) {
  const address = addressOf(text);
  if (address.length > 320) return false;
  const at = address.lastIndexOf("@");
  if (at < 1) return false;
  const local = address.slice(0, at);
  const labels = address.slice(at + 1).split(".");
  return (
    LOCAL.test(local) &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    labels.length >= 2 &&
    labels.every((l) => LABEL.test(l)) &&
    TOP.test(labels.at(-1) ?? "")
  );
}

/** An extension after the number: "x 12", "ext. 12", ", ext 12", "extension 12", "#12". */
const EXTENSION = /\s*,?\s*(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}$/i;
/**
 * The number itself: digits, the marks people group them by (an en or em dash as Word and Excel
 * write a hyphen), one + first, and a vanity word in either case.
 */
const DIALLED = /^\+?[\d\s().\-\u2013\u2014/A-Za-z]+$/;

/**
 * A phone number in any country's way of writing it, a vanity number ("1-800-FLOWERS"), or an
 * internal extension alone ("x1234"): at least three digits, at most 15 with its letters before an
 * extension, and nothing but digits, grouping marks and letters, read after NFC normalization.
 * Only text that is plainly no number ("call me", "n/a") is refused (reviews S1, R2-N2).
 */
export function isPhoneNumber(text: string) {
  const said = text.normalize("NFC").trim();
  if (/^(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}$/i.test(said)) return true;
  const number = said.replace(EXTENSION, "");
  const digits = number.replace(/\D/g, "").length;
  const letters = number.replace(/[^A-Za-z]/g, "").length;
  return DIALLED.test(number) && digits >= 3 && digits + letters <= 15 && letters <= 10;
}

/** What a type needs to check a value: the field's name for messages and its configuration. */
export interface TypedField {
  name: string;
  type: string;
  config: Record<string, unknown>;
}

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
export const optionsOf = (config: Record<string, unknown>): z.infer<typeof StoredOptions> => {
  const parsed = StoredOptions.safeParse(config.options ?? []);
  return parsed.success ? parsed.data : [];
};

/** A rating's maximum: its configuration's, else 5. */
export const ratingMax = (config: Record<string, unknown>) =>
  typeof config.max === "number" ? config.max : 5;

/** Why a rating's maximum is refused, by a request and by the service alike. */
export const RATING_MAX_PROBLEM = "The maximum is a whole number from 1 to 10.";

/** Why decimal places are refused, by a request and by the service alike. */
export const DECIMAL_PLACES_PROBLEM = "Decimal places are a whole number from 0 to 4.";

/** What each key of an Attribute's settings says, and the types that take it. */
const configKeyWords = {
  options: "A select's or multi-select's options, each by id and label; required for those types.",
  max: "A rating's maximum, a whole number from 1 to 10; 5 when not set.",
  currency: "A currency attribute's ISO 4217 code, such as USD; required, and set when it is made.",
  object_id: "A record reference's Object, by id; required, and set when it is made.",
  decimal_places:
    "A number's or currency's decimal places as shown, a whole number from 0 to 4; a number as typed and a currency at its minor units when not set. Stored values are never rounded.",
};

/** The types that take each key of an Attribute's settings; any other type refuses it. */
export const configKeyTypes: Record<keyof typeof configKeyWords, readonly AttributeTypeName[]> = {
  options: ["select", "multi_select"],
  max: ["rating"],
  currency: ["currency"],
  object_id: ["record_reference"],
  decimal_places: ["number", "currency"],
};

/**
 * An Attribute's settings as a request sets them (docs/data-model.md, Attribute types): the same
 * keys on every Attribute, each taken by the types `configKeyTypes` names, as Attio's attribute
 * carries one `config` with `currency` and `record_reference` on every attribute. A key outside
 * them is refused here, and a key the type does not take by the service.
 */
export const AttributeConfig = z.strictObject({
  options: SelectOptions.optional().meta({ description: configKeyWords.options }),
  max: z
    .int({ error: RATING_MAX_PROBLEM })
    .min(1, RATING_MAX_PROBLEM)
    .max(10, RATING_MAX_PROBLEM)
    .optional()
    .meta({ description: configKeyWords.max }),
  currency: currencyCode.optional().meta({ description: configKeyWords.currency }),
  object_id: rowId.optional().meta({ description: configKeyWords.object_id }),
  decimal_places: z
    .int({ error: DECIMAL_PLACES_PROBLEM })
    .min(0, DECIMAL_PLACES_PROBLEM)
    .max(4, DECIMAL_PLACES_PROBLEM)
    .optional()
    .meta({ description: configKeyWords.decimal_places }),
});

/**
 * An Attribute's settings as stored and answered: the same keys, read without a request's limits,
 * since every answer is parsed through its output and one row stored before a limit must not fail
 * every read of its Attributes.
 */
export const StoredAttributeConfig = z.object({
  options: StoredOptions.optional().meta({ description: configKeyWords.options }),
  max: z.int().optional().meta({ description: configKeyWords.max }),
  currency: z.string().optional().meta({ description: configKeyWords.currency }),
  object_id: z.string().optional().meta({ description: configKeyWords.object_id }),
  // Any number, so a stored 1.5 fails no read; a reader ignores places outside 0 to 4.
  decimal_places: z.number().optional().meta({ description: configKeyWords.decimal_places }),
});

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
  email(value, field) {
    const checked = text(value, field);
    if (!checked.ok) return checked;
    if (isEmailAddress(value as string)) return stored(addressOf(value as string));
    return bad(field, "an email address, such as name@example.org");
  },
  phone(value, field) {
    const said =
      typeof value === "string"
        ? value
        : value && typeof value === "object"
          ? (value as { e164?: unknown }).e164
          : undefined;
    if (typeof said !== "string" || !isPhoneNumber(said))
      return bad(field, "a phone number, such as +1 202 555 0143");
    if (typeof value !== "string") return stored(only(value as object, phoneParts));
    return stored(value.trim());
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
} satisfies Record<AttributeTypeName, (value: unknown, field: TypedField) => Checked>;

/** One element of a value, checked by its field's type. */
export function checkElement(field: TypedField, value: unknown): Checked {
  const check = (valueChecks as Record<string, (v: unknown, f: TypedField) => Checked>)[field.type];
  return check ? check(value, field) : bad(field, "a supported value");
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
function checkField(f: FormField, v: unknown): Checked | null {
  if (isEmptyAnswer(v, f.type)) return f.required ? problem(`${f.label} is required.`) : null;
  if (f.type !== "multi_select") return checkElement(typed(f), v);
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
): { values: Record<string, unknown>; issues: Issue[] } {
  const out: Record<string, unknown> = {};
  const issues: Issue[] = [];
  for (const f of schema.fields) {
    const checked = checkField(f, values[f.slug]);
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
): { ok: true; value: unknown[] } | { ok: false; message: string } {
  if (a.is_multi_value && value != null && !Array.isArray(value))
    return problem(`${a.name} takes a list of values.`) as { ok: false; message: string };
  const given: unknown[] = value == null ? [] : a.is_multi_value ? (value as unknown[]) : [value];
  const out: unknown[] = [];
  for (const v of given) {
    if (typeof v === "string" && v.trim() === "") continue;
    const checked = checkElement(a, v);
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
  { partial = false }: { partial?: boolean } = {},
): Issue[] {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const required = partial
    ? []
    : attributes.filter((a) => a.is_required && !a.archived_at).map((a) => a.slug);
  const issues: Issue[] = [];
  for (const slug of new Set([...Object.keys(values), ...required])) {
    const message = attributeProblem(bySlug.get(slug), slug, values[slug]);
    if (message) issues.push({ path: ["values", slug], message });
  }
  return issues;
}

/** The problem with one named value, or null: no such Attribute, archived, or its value refused. */
export function attributeProblem(
  a: CheckedAttribute | undefined,
  slug: string,
  value: unknown,
): string | null {
  if (!a) return `There is no attribute named ${slug}.`;
  if (a.archived_at) return `${a.name} is archived.`;
  const checked = checkAttributeValue(a, value);
  return checked.ok ? null : checked.message;
}

/** An Attribute as its default is read for a new Record. */
interface Defaulted {
  slug: string;
  archived_at: Date | string | null;
  default_value: unknown;
}

/** A new Record's values, each Attribute not archived and given none taking its default. */
export function withDefaults(
  attributes: readonly Defaulted[],
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out = { ...values };
  for (const a of attributes) {
    if (a.archived_at || a.default_value == null || out[a.slug] != null) continue;
    out[a.slug] = a.default_value;
  }
  return out;
}
