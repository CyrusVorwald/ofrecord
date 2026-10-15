import { uuidv7 } from "@ofrecord/db/ids";
import {
  canonical,
  type Fact,
  formatDate,
  formatDateTime,
  groupDigits,
  type Scalar,
} from "@ofrecord/engine";
import { type Issue, instant, isoDate, optionsIssue, SelectOptions } from "@ofrecord/schemas";
import { minorUnits } from "@ofrecord/schemas/currency";
import { currencyCode } from "@ofrecord/schemas/inputs";
import { addressParts } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { databaseCode, invalid, invalidFields, isServiceError, ServiceError } from "../errors.ts";
import { actorNames } from "../members.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { recordDisplayNames } from "./display-name.ts";

/**
 * Attribute values (docs/data-model.md, Attribute values rules 1 to 8): a new value closes the
 * old one at the same instant; contents are never updated; multi-value Attributes hold one row per
 * element; clearing closes and inserts nothing.
 */
export interface AttributeDef {
  id: string;
  object_id: string | null;
  process_id: string | null;
  slug: string;
  name: string;
  type: string;
  is_required: boolean;
  is_unique: boolean;
  is_multi_value: boolean;
  is_builtin: boolean;
  default_value: unknown;
  config: Record<string, unknown>;
  archived_at: Date | string | null;
}

/** What a type needs to check a value: the field's name for messages and its configuration. */
export interface TypedField {
  name: string;
  type: string;
  config: Record<string, unknown>;
}

/** A select's options, by id and label. */
type Options = z.infer<typeof SelectOptions>;

/** The options an Attribute's configuration names; none when it names none it can read. */
export const optionsOf = (config: Record<string, unknown>): Options => {
  const parsed = SelectOptions.safeParse(config.options ?? []);
  return parsed.success ? parsed.data : [];
};

/**
 * What turning a value into text needs beside the value: a select's options, Actors' names, and,
 * where the read knows them, the display names of the Records it refers to.
 */
interface TextContext {
  options: Options;
  actorName(id: string): string;
  recordName?(id: string): string | null;
}

interface AttributeType {
  /** The stored shape of one element, or throws `invalid` naming the field. */
  check(value: unknown, field: TypedField): unknown;
  /** The literal the engine reads (DECISIONS.md, facts as literals); null when the type has none. */
  literal(value: unknown): Scalar | null;
  /** One element as a person reads it, in notices, the emailed page, and the Audit package. */
  text(value: unknown, context: TextContext): string;
  /** The problem with an Attribute's configuration for the type, at its path in it, or null. */
  config?(config: Record<string, unknown>): Issue | null;
}

/**
 * The most digits an amount holds. The engine compares an amount as a double, and every decimal of
 * at most 15 significant digits converts to one and back unchanged, so no two amounts that differ
 * as written compare equal and no threshold is crossed by rounding.
 */
const AMOUNT_DIGITS = 15;

const bad = (field: TypedField, what: string) => invalid(`${field.name} must be ${what}.`);
const asString = (v: unknown): string | null => (typeof v === "string" ? v : null);
/** Text and numbers as they are; anything else as its JSON. */
const plainText = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" ? String(v) : JSON.stringify(v);
/** A date or an instant as the engine writes it, in UTC; anything unreadable as it is. */
const dated = (format: (date: Date) => string) => (v: unknown) => {
  const date = new Date(String(v));
  return typeof v === "string" && !Number.isNaN(date.getTime()) ? format(date) : plainText(v);
};
/** A number with its thousands grouped: "12,500". */
const numberText = (v: unknown): string =>
  typeof v === "number" ? groupDigits(String(v)) : plainText(v);

/** Whether `currency` is a code, refusing one other than the Attribute's own. */
function isCurrencyOf(field: TypedField, currency: unknown): currency is string {
  if (typeof currency !== "string" || !currencyCode.safeParse(currency).success) return false;
  const named = field.config.currency;
  if (typeof named === "string" && currency !== named) throw bad(field, `an amount in ${named}`);
  return true;
}

const text: AttributeType = {
  check(value, field) {
    if (typeof value !== "string") throw bad(field, "text");
    // A text value is a fact; a longer text is a document (DECISIONS.md).
    if (value.length > 10_000) throw invalid(`${field.name} is at most 10,000 characters.`);
    return value;
  },
  literal: asString,
  text: plainText,
};

/** Options added and renamed, each labelled and each id once (docs/data-model.md, Attribute types). */
function optionsProblem(options: unknown): Issue | null {
  const parsed = SelectOptions.safeParse(Array.isArray(options) ? options : []);
  const first = parsed.error?.issues[0];
  if (first)
    return {
      path: ["options", ...first.path.filter((k): k is string | number => typeof k !== "symbol")],
      message: first.message,
    };
  return optionsIssue(parsed.data);
}

const select: AttributeType = {
  check(value, field) {
    const options = optionsOf(field.config);
    const id = (value as { option_id?: unknown } | null)?.option_id;
    if (typeof id !== "string" || !options.some((o) => o.id === id)) {
      throw bad(field, "one of its options");
    }
    return { option_id: id };
  },
  literal: (v) => (v as { option_id: string }).option_id,
  config: (c) => optionsProblem(c.options),
  // A form answer holds the option's id as it is; a stored value wraps it.
  text(v, { options }) {
    const id = typeof v === "string" ? v : ((v as { option_id?: string }).option_id ?? "");
    return options.find((o) => o.id === id)?.label ?? id;
  },
};

/** A rating's maximum: its configuration's, else 5. */
export const ratingMax = (config: Record<string, unknown>) =>
  typeof config.max === "number" ? config.max : 5;

const reference = (
  key: "record_id" | "actor_id",
  what: string,
  text: AttributeType["text"],
): AttributeType => ({
  check(value, field) {
    const id = (value as Record<string, unknown> | null)?.[key];
    if (typeof id !== "string") throw bad(field, what);
    return { [key]: id };
  },
  literal: (v) => (v as Record<string, string>)[key] ?? null,
  text,
});

/** A value's parts the data model names (docs/data-model.md, Attribute types), since values are kept for good. */
const only = (value: object, parts: readonly string[]) =>
  Object.fromEntries(Object.entries(value).filter(([part]) => parts.includes(part)));
const phoneParts = ["e164", "raw"];
const locationParts = [...addressParts, "lat", "lng"];

/**
 * Every Attribute type (docs/data-model.md, Attribute types): how a value is checked before it is
 * stored, how it reduces to a literal for the engine, and how a person reads it. Adding a type is
 * one entry here.
 */
const attributeTypes = {
  text,
  email: text,
  phone: {
    check(value, field) {
      if (typeof value === "string") return value;
      if (
        value &&
        typeof value === "object" &&
        typeof (value as { e164?: unknown }).e164 === "string"
      ) {
        return only(value, phoneParts);
      }
      throw bad(field, "a phone number");
    },
    literal: (v) => (typeof v === "string" ? v : ((v as { e164?: string }).e164 ?? null)),
    text: (v) => (typeof v === "string" ? v : ((v as { e164?: string }).e164 ?? "")),
  },
  number: {
    check(value, field) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad(field, "a number");
      return value;
    },
    literal: (v) => (typeof v === "number" ? v : null),
    text: numberText,
  },
  rating: {
    check(value, field) {
      const max = ratingMax(field.config);
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max) {
        throw bad(field, `a whole number up to ${max}`);
      }
      return value;
    },
    literal: (v) => (typeof v === "number" ? v : null),
    text: plainText,
    config: ({ max }) =>
      max === undefined || (Number.isInteger(max) && (max as number) >= 1 && (max as number) <= 10)
        ? null
        : { path: ["max"], message: "The maximum is a whole number from 1 to 10." },
  },
  currency: {
    // Stored as typed, less grouping commas and leading zeros: "01,250.5" is "1250.5".
    check(value, field) {
      const { amount, currency } = (value ?? {}) as { amount?: unknown; currency?: unknown };
      if (!isCurrencyOf(field, currency))
        throw invalid(`${field.name} needs a three-letter currency code.`);
      const typed = typeof amount === "string" ? amount.trim() : "";
      const [, sign, whole, fraction = ""] =
        /^(-?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(typed) ?? [];
      if (whole === undefined) {
        throw typed.includes(",") && /^-?\d+(\.\d+)?$/.test(typed.replaceAll(",", ""))
          ? invalid(`${field.name} may have a comma only before each group of three digits.`)
          : bad(field, "a number, such as 30,000.00");
      }
      const digits = whole.replaceAll(",", "").replace(/^0+(?=\d)/, "");
      if (sign && /[1-9]/.test(digits + fraction))
        throw invalid(`${field.name} cannot be negative.`);
      if (digits.length + fraction.length > AMOUNT_DIGITS) {
        throw invalid(`${field.name} may have at most ${AMOUNT_DIGITS} digits.`);
      }
      const places = minorUnits(currency);
      if (fraction.length > places)
        throw invalid(
          places === 0
            ? `${field.name} may have no decimal places in ${currency}.`
            : `${field.name} may have at most ${places} decimal places in ${currency}.`,
        );
      return { amount: fraction ? `${digits}.${fraction}` : digits, currency };
    },
    literal: (v) => Number((v as { amount: string }).amount),
    config: ({ currency }) => {
      const error = currencyCode.safeParse(currency).error;
      return error ? { path: ["currency"], message: error.issues[0]?.message ?? "" } : null;
    },
    // Shown with the currency's decimals; a longer fraction, stored before the check, as stored.
    text(v) {
      const { amount, currency } = v as { amount?: string; currency?: string };
      const [whole, fraction = ""] = amount?.split(".") ?? [];
      const places = minorUnits(currency ?? "");
      const shown =
        amount && fraction.length < places ? `${whole}.${fraction.padEnd(places, "0")}` : amount;
      return [shown && groupDigits(shown), currency].filter(Boolean).join(" ");
    },
  },
  date: {
    check(value, field) {
      if (typeof value !== "string" || !isoDate.safeParse(value).success)
        throw bad(field, "a date");
      return value;
    },
    literal: asString,
    text: dated(formatDate),
  },
  timestamp: {
    check(value, field) {
      if (typeof value !== "string" || !instant.safeParse(value).success)
        throw bad(field, "a time");
      return value;
    },
    literal: asString,
    text: dated(formatDateTime),
  },
  checkbox: {
    check(value, field) {
      if (typeof value !== "boolean") throw bad(field, "yes or no");
      return value;
    },
    literal: (v) => (typeof v === "boolean" ? v : null),
    text: (v) => (v === true ? "Yes" : "No"),
  },
  select,
  multi_select: select,
  location: {
    check(value, field) {
      if (!value || typeof value !== "object") throw bad(field, "an address");
      return only(value, locationParts);
    },
    // Locations are not facts (DECISIONS.md).
    literal: () => null,
    // In the order an address is written, since jsonb keeps its keys in an order of its own.
    text: (v) =>
      typeof v === "object"
        ? addressParts
            .map((part) => (v as Record<string, unknown>)[part])
            .filter((part) => typeof part === "string" && part !== "")
            .join(", ")
        : String(v),
  },
  record_reference: reference("record_id", "a record", (v, { recordName }) => {
    const id = (v as { record_id?: string }).record_id;
    return (id && recordName?.(id)) || "Another record";
  }),
  actor_reference: reference("actor_id", "a person", (v, { actorName }) => {
    const id = (v as { actor_id?: string }).actor_id;
    return id ? actorName(id) : "";
  }),
} satisfies Record<string, AttributeType>;

export type AttributeTypeName = keyof typeof attributeTypes;
export const attributeTypeNames = Object.keys(attributeTypes) as [
  AttributeTypeName,
  ...AttributeTypeName[],
];

/** The Attribute type of a type name; undefined for a name that is none. */
const typeFor = (type: string): AttributeType | undefined =>
  (attributeTypes as Record<string, AttributeType>)[type];

const typeOf = (field: TypedField): AttributeType => {
  const t = typeFor(field.type);
  if (!t) throw bad(field, "a supported value");
  return t;
};

const attributeColumns = sql`id, object_id, process_id, slug, name, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config, archived_at`;

export async function attributesOfObject(tx: Tx, objectId: string): Promise<AttributeDef[]> {
  return rows<AttributeDef>(
    tx,
    sql`SELECT ${attributeColumns} FROM attributes WHERE object_id = ${objectId} ORDER BY id`,
  );
}

export async function attributesOfProcess(tx: Tx, processId: string): Promise<AttributeDef[]> {
  return rows<AttributeDef>(
    tx,
    sql`SELECT ${attributeColumns} FROM attributes WHERE process_id = ${processId} ORDER BY id`,
  );
}

/** One element of a value, checked by type. Returns the stored shape or throws `invalid`. */
export function checkElement(field: TypedField, value: unknown): unknown {
  return typeOf(field).check(value, field);
}

/**
 * The elements to store for one Attribute: an array for multi-value Attributes, else one element or
 * none. Blank text is no value, so it is never stored.
 */
function checkValue(a: AttributeDef, value: unknown): unknown[] {
  if (a.is_multi_value && value != null && !Array.isArray(value))
    throw invalid(`${a.name} takes a list of values.`);
  const given: unknown[] = value == null ? [] : a.is_multi_value ? (value as unknown[]) : [value];
  return given
    .filter((v) => !(typeof v === "string" && v.trim() === ""))
    .map((v) => checkElement(a, v));
}

/**
 * The Attribute a value names, not archived, and the value's elements, present when required and,
 * for a unique Attribute, short enough for its index to hold in any script, or throws `invalid`.
 */
export function checkNamed(bySlug: ReadonlyMap<string, AttributeDef>, slug: string, raw: unknown) {
  const a = bySlug.get(slug);
  if (!a) throw invalid(`There is no attribute named ${slug}.`);
  if (a.archived_at) throw invalid(`${a.name} is archived.`);
  const elements = checkValue(a, raw);
  if (a.is_required && elements.length === 0) throw invalid(`${a.name} is required.`);
  if (a.is_unique && elements.some((e) => (typeof e === "string" ? e : canonical(e)).length > 500))
    throw invalid(`${a.name} is at most 500 characters.`);
  return [a, elements] as const;
}

/** Types that hold one value, each with what a definition holding several is told. */
const choiceHoldsOne = "Choice and Yes or no hold one value; Choices hold several.";
const holdsOne: Record<string, string> = {
  select: choiceHoldsOne,
  checkbox: choiceHoldsOne,
  location: "An address holds one value.",
};

/** Types whose default would name a row or a place no check can vouch for. */
const takesNoDefault = new Set(["record_reference", "actor_reference", "location"]);

/**
 * The first problem with an Attribute's definition, at its field: its configuration, by its type,
 * then its default, which only an Object's Attribute, not unique, of a type that names no row
 * takes, checked as a value of the Attribute.
 */
export function definitionIssues(
  a: Pick<
    AttributeDef,
    "name" | "type" | "is_multi_value" | "is_unique" | "process_id" | "config" | "default_value"
  >,
): Issue[] {
  const problem = typeOf(a).config?.(a.config);
  if (problem) return [{ path: ["config", ...problem.path], message: problem.message }];
  const single = a.is_multi_value && holdsOne[a.type];
  if (single) return [{ path: ["is_multi_value"], message: single }];
  if (a.default_value == null) return [];
  const refused = a.is_unique
    ? "A unique attribute takes no default."
    : a.process_id
      ? "A process's own attribute takes no default."
      : takesNoDefault.has(a.type)
        ? "A record, person, or address attribute takes no default."
        : null;
  if (refused) return [{ path: ["default_value"], message: refused }];
  try {
    checkValue(a as AttributeDef, a.default_value);
    return [];
  } catch (error) {
    if (!isServiceError(error, "invalid")) throw error;
    return [{ path: ["default_value"], message: error.message }];
  }
}

/** A new Record's values, each Attribute not archived and given none taking its default. */
export function withDefaults(
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out = { ...values };
  for (const a of attributes) {
    if (!a.archived_at && a.default_value != null && out[a.slug] == null)
      out[a.slug] = a.default_value;
  }
  return out;
}

/**
 * A Record's value another Record's unique Attribute already holds (rule 8), named at its field, or
 * the error itself. Only a unique Attribute's current values have an index to clash with, and under
 * row-level security Postgres leaves the key out of the error, so each unique Attribute's values
 * are written by a statement of their own; a Case's clash is left to the registry's translation.
 */
function uniqueClash(error: unknown, a: AttributeDef): unknown {
  if (databaseCode(error) !== "23505") return error;
  const message = `Another record has this ${a.name}.`;
  return new ServiceError("conflict", message, { issues: [{ path: ["values", a.slug], message }] });
}

/**
 * At each value, a reference to no record of its Attribute's Object that the caller can see: a
 * record hidden from them answers as a missing one does, so a reference reveals nothing. A value
 * that is no reference is left to its type's check.
 */
export async function foreignRecordIssues(
  tx: Tx,
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
): Promise<Issue[]> {
  const idsOf = (a: AttributeDef) =>
    [values[a.slug]]
      .flat()
      .map((e) => (e as { record_id?: unknown } | null)?.record_id)
      .filter((id) => typeof id === "string");
  const references = attributes.filter((a) => a.type === "record_reference");
  const ids = references.flatMap(idsOf);
  if (!ids.length) return [];
  const found = await rows<{ id: string; object_id: string }>(
    tx,
    sql`SELECT id, object_id FROM records WHERE id = ANY(${uuidArray(ids)})`,
  );
  return references
    .filter((a) =>
      idsOf(a).some((id) => !found.some((r) => r.id === id && r.object_id === a.config.object_id)),
    )
    .map((a) => ({ path: ["values", a.slug], message: bad(a, "a record").message }));
}

/** Who writes the values, where, and at what instant: the scope, the channel, and the Project. */
type ValueScope = Scope & { channel: string; projectId: string | null };

/** The column naming a value's owner, and the owner's id. */
const ownerKey = (owner: { record_id: string } | { case_id: string }) =>
  "record_id" in owner
    ? (["record_id", owner.record_id] as const)
    : (["case_id", owner.case_id] as const);

/** Applies rules 1, 5, and 6; returns the slugs changed, each one's literal before, and the new row ids. */
export async function setValues(
  tx: Tx,
  scope: ValueScope,
  owner: { record_id: string } | { case_id: string },
  attributes: AttributeDef[],
  values: Record<string, unknown>,
  opts: {
    /** The history entry the values belong to, for a Case's. */
    historyId?: string;
    /** The id of the first row written, when the caller minted it beforehand. */
    firstValueId?: string;
  } = {},
): Promise<{ changed: string[]; previous: Record<string, Fact>; valueIds: string[] }> {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const named = Object.entries(values).map(([slug, raw]) => checkNamed(bySlug, slug, raw));
  const [column, ownerId] = ownerKey(owner);
  const ownerColumn = sql.raw(column);
  const current = await readValues(tx, owner, attributes, null);
  const changed: string[] = [];
  const previous: Record<string, Fact> = {};
  const valueIds: string[] = [];
  /** Each changed Attribute and the rows of its new values. */
  const writes: [AttributeDef, SQL[]][] = [];
  const historyId = opts.historyId ?? null;
  for (const [a, elements] of named) {
    const after = a.is_multi_value ? elements : (elements[0] ?? null);
    if (canonical(current[a.slug]) === canonical(after)) continue;
    changed.push(a.slug);
    previous[a.slug] = toLiteral(a, current[a.slug]);
    const rows = elements.map((element, ordinal) => {
      const id = valueIds.length === 0 && opts.firstValueId ? opts.firstValueId : uuidv7();
      valueIds.push(id);
      return sql`(${id}, ${scope.organizationId}, ${scope.projectId}, ${a.id}, ${ownerId}, ${jsonb(element)}, ${ordinal}, ${scope.now}, ${scope.channel}, ${historyId}, ${scope.actorId})`;
    });
    writes.push([a, rows]);
  }
  const foreign = await foreignRecordIssues(
    tx,
    attributes.filter((a) => changed.includes(a.slug)),
    Object.fromEntries(named.map(([a, elements]) => [a.slug, elements])),
  );
  if (foreign.length) throw invalidFields(foreign);
  if (writes.length) {
    await tx.execute(
      sql`UPDATE attribute_values SET active_until = ${scope.now}
           WHERE ${ownerColumn} = ${ownerId} AND attribute_id = ANY(${uuidArray(writes.map(([a]) => a.id))}) AND active_until IS NULL`,
    );
  }
  const insert = (rows: SQL[]) =>
    tx.execute(
      sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, ${ownerColumn}, value, ordinal, active_from, channel, history_id, created_by_actor_id)
          VALUES ${sql.join(rows, sql`, `)}`,
    );
  const alone = ([a]: [AttributeDef, SQL[]]) => a.is_unique && "record_id" in owner;
  const batch = writes.filter((w) => !alone(w)).flatMap(([, rows]) => rows);
  if (batch.length) await insert(batch);
  for (const [a, rows] of writes.filter((w) => alone(w) && w[1].length)) {
    await insert(rows).catch((error: unknown) => {
      throw uniqueClash(error, a);
    });
  }
  return { changed, previous, valueIds };
}

/** The rows active now, or at an instant: set by then and not yet closed. */
const activeAt = (asOf: Date | null) =>
  asOf
    ? sql`active_from <= ${asOf} AND (active_until IS NULL OR active_until > ${asOf})`
    : sql`active_until IS NULL`;

/** What a read keys by slug: each value, or the id of the row that holds it. */
type Held = "value" | "id";

function valuesBySlug(
  attributes: readonly AttributeDef[],
  found: readonly { attribute_id: string; value: unknown; id: string }[],
  held: Held,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const a of attributes) {
    const mine = found.filter((v) => v.attribute_id === a.id).map((v) => v[held]);
    out[a.slug] = a.is_multi_value ? mine : (mine[0] ?? null);
  }
  return out;
}

/**
 * Current (or as-of) values of each owner, in one query, keyed by its Attributes' slugs; a
 * multi-value Attribute is an array.
 */
async function readOwners(
  tx: Tx,
  column: "record_id" | "case_id",
  owners: readonly { id: string; attributes: readonly AttributeDef[] }[],
  asOf: Date | null,
  held: Held = "value",
): Promise<Record<string, unknown>[]> {
  const found = owners.length
    ? await rows<{ owner: string; attribute_id: string; value: unknown; id: string }>(
        tx,
        sql`SELECT ${sql.raw(column)} AS owner, attribute_id, value, id FROM attribute_values
             WHERE ${sql.raw(column)} = ANY(${uuidArray(owners.map((o) => o.id))}) AND ${activeAt(asOf)}
             ORDER BY attribute_id, ordinal`,
      )
    : [];
  return owners.map((o) =>
    valuesBySlug(
      o.attributes,
      found.filter((v) => v.owner === o.id),
      held,
    ),
  );
}

/** Current (or as-of) values of one owner, keyed by Attribute slug; a multi-value Attribute is an array. */
export async function readValues(
  tx: Tx,
  owner: { record_id: string } | { case_id: string },
  attributes: readonly AttributeDef[],
  asOf: Date | null,
  held: Held = "value",
): Promise<Record<string, unknown>> {
  const [column, id] = ownerKey(owner);
  const [values = {}] = await readOwners(tx, column, [{ id, attributes }], asOf, held);
  return values;
}

/** `readValues` for many Records in one query, each by its own Attributes. */
export const readRecordValues = (
  tx: Tx,
  records: readonly { id: string; attributes: readonly AttributeDef[] }[],
  asOf: Date | null,
) => readOwners(tx, "record_id", records, asOf);

/**
 * The values a Case sees at an instant (or now, for null): each Attribute's Case value unless it is
 * empty, else the Record's. Process Attributes have only Case values. With `held` of `id`, the ids
 * of the rows that hold them.
 */
export async function effectiveValues(
  tx: Tx,
  row: { id: string; record_id: string },
  attributes: AttributeDef[],
  asOf: Date | null,
  held: Held = "value",
): Promise<Record<string, unknown>> {
  const [values = {}] = await effectiveValuesOf(tx, [{ row, attributes }], asOf, held);
  return values;
}

/** `effectiveValues` for many Cases in two statements, each by its own Attributes, in order. */
export async function effectiveValuesOf(
  tx: Tx,
  cases: readonly { row: { id: string; record_id: string }; attributes: readonly AttributeDef[] }[],
  asOf: Date | null,
  held: Held = "value",
): Promise<Record<string, unknown>[]> {
  const recordValues = await readOwners(
    tx,
    "record_id",
    cases.map((c) => ({
      id: c.row.record_id,
      attributes: c.attributes.filter((a) => a.process_id === null),
    })),
    asOf,
    held,
  );
  const caseValues = await readOwners(
    tx,
    "case_id",
    cases.map((c) => ({ id: c.row.id, attributes: c.attributes })),
    asOf,
    held,
  );
  return cases.map((c, i) =>
    caseOverRecord(c.attributes, caseValues[i] ?? {}, recordValues[i] ?? {}),
  );
}

/** Each Attribute's Case value unless it is empty, else the Record's. */
function caseOverRecord(
  attributes: readonly AttributeDef[],
  caseValues: Record<string, unknown>,
  recordValues: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const a of attributes) {
    const own = caseValues[a.slug];
    out[a.slug] =
      own === null || own === undefined || (Array.isArray(own) && own.length === 0)
        ? recordValues[a.slug]
        : own;
  }
  return out;
}

/**
 * Every problem with a Record's values, each at `["values", slug]`: a value refused or, where
 * required, missing, then, for a new Record and not a `partial` change, a required Attribute, not
 * archived, given no value.
 */
export function recordIssues(
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
  { partial = false } = {},
): Issue[] {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const issues: Issue[] = [];
  const required = partial
    ? []
    : attributes.filter((a) => a.is_required && !a.archived_at).map((a) => a.slug);
  for (const slug of new Set([...Object.keys(values), ...required])) {
    try {
      checkNamed(bySlug, slug, values[slug]);
    } catch (error) {
      if (!isServiceError(error, "invalid")) throw error;
      issues.push({ path: ["values", slug], message: error.message });
    }
  }
  return issues;
}

/** Facts reach the engine as literals (DECISIONS.md); arrays for multi-value Attributes; null when unset. */
export function toLiteral(a: AttributeDef, value: unknown): Fact {
  const type = typeFor(a.type);
  const element = (v: unknown): Scalar | null =>
    v === null || v === undefined || !type ? null : type.literal(v);
  if (a.is_multi_value) {
    return (Array.isArray(value) ? value : []).map(element).filter((x): x is Scalar => x !== null);
  }
  return element(value);
}

/**
 * How one read turns values into text, its context read once: the name of each Actor and the
 * display name of each Record `values` refers to, as of the read's instant. Every read, notice,
 * emailed page, and Audit package texts its values through it, so a value prints the same in each;
 * a Form field is texted as an Attribute of its type with its options as its configuration.
 */
export async function valueTexter(
  tx: Tx,
  values: readonly { type: string; value: unknown }[],
  asOf: Date | null,
): Promise<(a: { type: string; config: Record<string, unknown> }, value: unknown) => string> {
  const named = (type: string, key: string) =>
    values
      .filter((v) => v.type === type)
      .flatMap((v) => (Array.isArray(v.value) ? v.value : [v.value]))
      .flatMap((v) => (typeof v?.[key] === "string" ? [v[key] as string] : []));
  const actorIds = named("actor_reference", "actor_id");
  const names = await actorNames(tx, actorIds);
  const records = await recordDisplayNames(
    tx,
    named("record_reference", "record_id").map((record_id) => ({ record_id, number: 0 })),
    asOf,
  );
  return (a, value) =>
    valueText(a.type, value, {
      options: optionsOf(a.config),
      actorName: (id) => names[id] ?? "Someone",
      recordName: records.text,
    });
}

/**
 * A value as a person reads it, the same in notices, the emailed page, and the Audit package: each
 * element by its type's `text`, a list joined with commas, and nothing for no value. A form field's
 * type is one of the Attribute types; any other is shown as it is.
 */
export function valueText(type: string, value: unknown, context: TextContext): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return value
      .map((v) => valueText(type, v, context))
      .filter(Boolean)
      .join(", ");
  }
  const t = typeFor(type);
  return t ? t.text(value, context) : plainText(value);
}
