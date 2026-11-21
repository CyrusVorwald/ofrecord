import { uuidv7 } from "@ofrecord/db/ids";
import {
  canonical,
  type Fact,
  formatDate,
  formatDateTime,
  type Scalar,
  SOMEONE,
} from "@ofrecord/engine";
import {
  type Channel,
  currencyCode,
  type Issue,
  optionsIssue,
  SelectOptions,
} from "@ofrecord/schemas";
import { type AttributeTypeName, addressParts } from "@ofrecord/schemas/lists";
import { formatNumber, type NumberFormat } from "@ofrecord/schemas/number-format";
import {
  attributeProblem,
  checkAttributeValue,
  checkElement as checkedElement,
  configKeyTypes,
  DECIMAL_PLACES_PROBLEM,
  optionsOf,
  RATING_MAX_PROBLEM,
  ratingMax,
  recordValueIssues,
  type TypedField,
  withDefaults,
} from "@ofrecord/schemas/value-checks";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { databaseCode, invalid, invalidFields, isServiceError, ServiceError } from "../errors.ts";
import { actorNames } from "../members.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { archivedAt, recordNames } from "./display-name.ts";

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

export { optionsOf, ratingMax, type TypedField, withDefaults };

/** A select's options, by id and label. */
type Options = z.infer<typeof SelectOptions>;

/**
 * What turning a value into text needs beside the value: a select's options, Actors' names, and,
 * where the read knows them, the display names of the Records it refers to and the decimal places
 * a number or an amount is shown at.
 */
interface TextContext {
  options: Options;
  actorName(id: string): string;
  recordName?(id: string): string | null;
  decimal_places?: number;
}

interface AttributeType {
  /** The literal the engine reads (DECISIONS.md, facts as literals); null when the type has none. */
  literal(value: unknown): Scalar | null;
  /** One element as a person reads it, in notices, the emailed page, and the Audit package. */
  text(value: unknown, context: TextContext): string;
  /** The problem with an Attribute's configuration for the type, at its path in it, or null. */
  config?(config: Record<string, unknown>): Issue | null;
}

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

const text: AttributeType = { literal: asString, text: plainText };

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

/** Decimal places, when set, are a whole number from 0 to 4, as the contract holds a request to. */
const placesProblem = ({ decimal_places: places }: Record<string, unknown>): Issue | null =>
  places === undefined ||
  (Number.isInteger(places) && (places as number) >= 0 && (places as number) <= 4)
    ? null
    : { path: ["decimal_places"], message: DECIMAL_PLACES_PROBLEM };

const select: AttributeType = {
  literal: (v) => (v as { option_id: string }).option_id,
  config: (c) => optionsProblem(c.options),
  // A form answer holds the option's id as it is; a stored value wraps it.
  text(v, { options }) {
    const id = typeof v === "string" ? v : ((v as { option_id?: string }).option_id ?? "");
    return options.find((o) => o.id === id)?.label ?? id;
  },
};

const reference = (key: "record_id" | "actor_id", text: AttributeType["text"]): AttributeType => ({
  literal: (v) => (v as Record<string, string>)[key] ?? null,
  text,
});

/**
 * Every Attribute type (docs/data-model.md, Attribute types): how it reduces to a literal for the
 * engine and how a person reads it; how a value is checked before it is stored is the type's entry
 * in `valueChecks` (`@ofrecord/schemas/value-checks`), which the browser checks a form by too.
 * Adding a type is one entry here and one there.
 */
const attributeTypes = {
  text,
  email: text,
  phone: {
    literal: (v) => (typeof v === "string" ? v : ((v as { e164?: string }).e164 ?? null)),
    text: (v) => (typeof v === "string" ? v : ((v as { e164?: string }).e164 ?? "")),
  },
  number: {
    literal: (v) => (typeof v === "number" ? v : null),
    config: placesProblem,
    // "12,500", or at the Attribute's decimal places.
    text: (v, { decimal_places }) =>
      typeof v === "number" ? formatNumber(v, { decimal_places }) : plainText(v),
  },
  rating: {
    literal: (v) => (typeof v === "number" ? v : null),
    text: plainText,
    config: ({ max }) =>
      max === undefined || (Number.isInteger(max) && (max as number) >= 1 && (max as number) <= 10)
        ? null
        : { path: ["max"], message: RATING_MAX_PROBLEM },
  },
  currency: {
    literal: (v) => Number((v as { amount: string }).amount),
    config: (config) => {
      const error = currencyCode.safeParse(config.currency).error;
      if (error) return { path: ["currency"], message: error.issues[0]?.message ?? "" };
      return placesProblem(config);
    },
    // At the Attribute's decimal places, else the currency's; a longer fraction, stored before
    // the check, as stored.
    text(v, { decimal_places }) {
      const { amount, currency } = v as { amount?: string; currency?: string };
      return amount
        ? formatNumber(amount, { currency: currency ?? "", decimal_places })
        : (currency ?? "");
    },
  },
  date: { literal: asString, text: dated(formatDate) },
  timestamp: { literal: asString, text: dated(formatDateTime) },
  checkbox: {
    literal: (v) => (typeof v === "boolean" ? v : null),
    text: (v) => (v === true ? "Yes" : "No"),
  },
  select,
  multi_select: select,
  location: {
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
  record_reference: reference("record_id", (v, { recordName }) => {
    const id = (v as { record_id?: string }).record_id;
    return (id && recordName?.(id)) || "Another record";
  }),
  actor_reference: reference("actor_id", (v, { actorName }) => {
    const id = (v as { actor_id?: string }).actor_id;
    return id ? actorName(id) : "";
  }),
} satisfies Record<AttributeTypeName, AttributeType>;

/** The Attribute type of a type name; undefined for a name that is none. */
const typeFor = (type: string): AttributeType | undefined =>
  (attributeTypes as Record<string, AttributeType>)[type];

const typeOf = (field: TypedField): AttributeType => {
  const t = typeFor(field.type);
  if (!t) throw bad(field, "a supported value");
  return t;
};

const attributeColumns = sql`id, object_id, process_id, slug, name, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config`;

/** Its archive as it stands now, or as it stood at `asOf`, as `archived_at`. */
const archiveColumn = (asOf: Date | null | undefined) =>
  asOf ? sql`${archivedAt(sql`attributes`, asOf)} AS archived_at` : sql`archived_at`;

export async function attributesOfObject(
  tx: Tx,
  objectId: string,
  asOf?: Date | null,
): Promise<AttributeDef[]> {
  return rows<AttributeDef>(
    tx,
    sql`SELECT ${attributeColumns}, ${archiveColumn(asOf)} FROM attributes WHERE object_id = ${objectId} ORDER BY id`,
  );
}

export async function attributesOfProcess(
  tx: Tx,
  processId: string,
  asOf?: Date | null,
): Promise<AttributeDef[]> {
  return rows<AttributeDef>(
    tx,
    sql`SELECT ${attributeColumns}, ${archiveColumn(asOf)} FROM attributes WHERE process_id = ${processId} ORDER BY id`,
  );
}

/** One element of a value, checked by type. Returns the stored shape or throws `invalid`. */
export function checkElement(field: TypedField, value: unknown): unknown {
  const checked = checkedElement(field, value);
  if (!checked.ok) throw invalid(checked.message);
  return checked.value;
}

/**
 * The elements to store for one Attribute: an array for multi-value Attributes, else one element or
 * none. Blank text is no value, so it is never stored.
 */
function checkValue(a: AttributeDef, value: unknown): unknown[] {
  const checked = checkAttributeValue({ ...a, is_required: false }, value);
  if (!checked.ok) throw invalid(checked.message);
  return checked.value;
}

/**
 * The Attribute a value names, not archived, and the value's elements, present when required and,
 * for a unique Attribute, short enough for its index to hold in any script, or throws `invalid`.
 */
export function checkNamed(bySlug: ReadonlyMap<string, AttributeDef>, slug: string, raw: unknown) {
  const a = bySlug.get(slug);
  const problem = attributeProblem(a, slug, raw);
  if (problem || !a) throw invalid(problem ?? "");
  const elements = checkValue(a, raw);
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

/** Each setting as a sentence names it. */
const settingWords: Record<keyof typeof configKeyTypes, string> = {
  options: "options",
  max: "maximum",
  currency: "currency",
  object_id: "object",
  decimal_places: "decimal places",
};

/**
 * A setting the Attribute's type does not take, at its key (schemas D-2): every Attribute carries
 * the same keys, each taken only by the types `configKeyTypes` names. Read of the config a request
 * sends, so a key stored before the rule never refuses a change that does not touch it.
 */
export function strayConfig(a: { type: string; config: Record<string, unknown> }): Issue | null {
  const key = Object.keys(a.config).find(
    (k) => !(configKeyTypes as Record<string, readonly string[]>)[k]?.includes(a.type),
  );
  if (key === undefined) return null;
  const type = a.type.replaceAll("_", " ");
  const words = (settingWords as Record<string, string>)[key] ?? key;
  return {
    path: ["config", key],
    message: `${/^[aeiou]/.test(type) ? "An" : "A"} ${type} attribute takes no ${words}.`,
  };
}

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

/**
 * A Record's value another Record's unique Attribute already holds (rule 8), named at its field, or
 * the error itself. Only a unique Attribute's current values have an index to clash with, and under
 * row-level security Postgres leaves the key out of the error, so each unique Attribute's values
 * are written by a statement of their own; a Case's clash is left to the registry's translation.
 */
export function uniqueClash(error: unknown, a: AttributeDef): unknown {
  if (databaseCode(error) !== "23505") return error;
  const message = `Another record has this ${a.name}.`;
  return new ServiceError("conflict", message, { issues: [{ path: ["values", a.slug], message }] });
}

/** What a reference to no record of its Attribute's Object says, at its field. */
export const notARecord = (a: TypedField) => bad(a, "a record").message;

/**
 * The Records `ids` that a reference may name, each held `FOR KEY SHARE` until the write commits
 * (wave 7, eow-c C1): one the caller sees and no import's Undo archived. The lock conflicts with
 * the `FOR UPDATE` an Undo takes on the Records it archives, so either the Undo waits for the
 * reference and then finds it, or the reference waits for the Undo and then finds the Record gone.
 * In id order, as every lock of several rows is taken.
 */
export function referable(tx: Tx, ids: readonly string[]) {
  return rows<{ id: string; object_id: string }>(
    tx,
    sql`SELECT id, object_id FROM records WHERE id = ANY(${uuidArray([...new Set(ids)])}) AND archived_at IS NULL
         ORDER BY id FOR KEY SHARE`,
  );
}

/**
 * At each value, a reference to no record of its Attribute's Object that the caller can see: a
 * record hidden from them, or archived, answers as a missing one does, so a reference reveals
 * nothing. A value that is no reference is left to its type's check.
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
  const found = await referable(tx, ids);
  return references
    .filter((a) =>
      idsOf(a).some((id) => !found.some((r) => r.id === id && r.object_id === a.config.object_id)),
    )
    .map((a) => ({ path: ["values", a.slug], message: notARecord(a) }));
}

/** Who writes the values, where, and at what instant: the scope, the channel, and the Project. */
export type ValueScope = Scope & { channel: Channel; projectId: string | null };

/** The column naming a value's owner, and the owner's id. */
const ownerKey = (owner: { record_id: string } | { case_id: string }) =>
  "record_id" in owner
    ? (["record_id", owner.record_id] as const)
    : (["case_id", owner.case_id] as const);

/** Applies rules 1, 5, and 6; returns the slugs changed, each one's literal before, and the new row ids. */
/**
 * The uniqueness of each Attribute a write is about to write values of, read as it stands and
 * locked `FOR KEY SHARE` until the write commits. `update-attribute` takes the Attribute `FOR
 * UPDATE`, so a change of its uniqueness waits for the write, and the flag sent with each value is
 * the one the table's statement check holds it to (`attribute_values_check_scope`; eow-b review N1). In id order,
 * as every lock of several rows is taken, and before the write closes any value (R2-S1). It is the
 * lock the value's `attribute_id` foreign key takes at the first insert anyway, as the table's
 * owner and outside row security, taken earlier: it opens no way to hold an Attribute there was not.
 */
export async function lockedUniqueness(tx: Tx, ids: readonly string[]) {
  if (!ids.length) return new Map<string, boolean>();
  const found = await rows<{ id: string; is_unique: boolean }>(
    tx,
    sql`SELECT id, is_unique FROM attributes WHERE id = ANY(${uuidArray([...new Set(ids)])}) ORDER BY id FOR KEY SHARE`,
  );
  return new Map(found.map((r) => [r.id, r.is_unique]));
}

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
  const changing = named.filter(
    ([a, elements]) =>
      canonical(current[a.slug]) !== canonical(a.is_multi_value ? elements : (elements[0] ?? null)),
  );
  // Only the Attributes whose values change are locked, before any value is closed.
  const uniqueness = await lockedUniqueness(
    tx,
    changing.map(([a]) => a.id),
  );
  const unique = (a: AttributeDef) => uniqueness.get(a.id) ?? a.is_unique;
  for (const [a, elements] of changing) {
    changed.push(a.slug);
    previous[a.slug] = toLiteral(a, current[a.slug]);
    const rows = elements.map((element, ordinal) => {
      const id = valueIds.length === 0 && opts.firstValueId ? opts.firstValueId : uuidv7();
      valueIds.push(id);
      return sql`(${id}, ${scope.organizationId}, ${scope.projectId}, ${a.id}, ${ownerId}, ${jsonb(element)}, ${ordinal}, ${scope.now}, ${scope.channel}, ${historyId}, ${unique(a)}, ${scope.actorId})`;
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
      // The Attribute's uniqueness written with each value, which the table's check holds to it.
      sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, ${ownerColumn}, value, ordinal, active_from, channel, history_id, enforced_unique, created_by_actor_id)
          VALUES ${sql.join(rows, sql`, `)}`,
    );
  const alone = ([a]: [AttributeDef, SQL[]]) => unique(a) && "record_id" in owner;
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

export function valuesBySlug(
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
  // Grouped once: filtering every value found for each owner was quadratic, and held the event
  // loop, every request of the process with it, 5 to 14 s for an import at its ceiling.
  const byOwner = Map.groupBy(found, (v) => v.owner);
  return owners.map((o) => valuesBySlug(o.attributes, byOwner.get(o.id) ?? [], held));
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
 * Every problem with a Record's values, each at `["values", slug]`: what the values' own check
 * finds (`recordValueIssues`, which the browser checks a form by too), then a unique Attribute's
 * value too long for its index.
 */
export function recordIssues(
  attributes: readonly AttributeDef[],
  values: Readonly<Record<string, unknown>>,
  { partial = false } = {},
): Issue[] {
  const issues = recordValueIssues(attributes, values, { partial });
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  for (const slug of Object.keys(values)) {
    if (issues.some((i) => i.path[1] === slug)) continue;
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
 * What a texter keeps exact, whatever decimal places an Attribute shows (DECISIONS.md, decimal
 * places): `money`, an amount, as a decision's sentence must name it (I18-2); `all`, every number
 * and amount, as a file read back or a Check's input must hold it.
 */
export type Exact = "money" | "all";

/** The decimal places a value of the Attribute is shown at by a texter keeping `exact`, if any. */
export function shownPlaces(
  a: { type: string; config: Record<string, unknown> },
  exact?: Exact,
): number | undefined {
  if (exact === "all" || (exact === "money" && a.type === "currency")) return undefined;
  const places = a.config.decimal_places;
  return typeof places === "number" ? places : undefined;
}

/**
 * How the engine names each fact in a decision's sentence, by slug: an amount exact with its
 * currency, and a number at its decimal places. A fact named here by no format is said as it is.
 */
export function factFormats(
  attributes: readonly { slug: string; type: string; config: Record<string, unknown> }[],
): Record<string, NumberFormat> {
  const formats: Record<string, NumberFormat> = {};
  for (const a of attributes) {
    const places = shownPlaces(a, "money");
    if (a.type === "currency" && typeof a.config.currency === "string")
      formats[a.slug] = { currency: a.config.currency };
    else if (a.type === "number" && places !== undefined)
      formats[a.slug] = { decimal_places: places };
  }
  return formats;
}

/**
 * How one read turns values into text, its context read once: the name of each Actor and the
 * display name of each Record `values` refers to, as of the read's instant. Every read, notice,
 * emailed page, and Audit package texts its values through it, so a value prints the same in each;
 * a Form field is texted as an Attribute of its type with its options as its configuration. A
 * number or an amount is shown at its Attribute's decimal places but where `exact` keeps it.
 */
export async function valueTexter(
  tx: Tx,
  values: readonly { type: string; value: unknown }[],
  asOf: Date | null,
  exact?: Exact,
): Promise<(a: { type: string; config: Record<string, unknown> }, value: unknown) => string> {
  const named = (type: string, key: string) =>
    values
      .filter((v) => v.type === type)
      .flatMap((v) => (Array.isArray(v.value) ? v.value : [v.value]))
      .flatMap((v) => (typeof v?.[key] === "string" ? [v[key] as string] : []));
  const actorIds = named("actor_reference", "actor_id");
  const names = await actorNames(tx, actorIds);
  const records = await recordNames(tx, named("record_reference", "record_id"), asOf);
  return (a, value) => {
    const places = shownPlaces(a, exact);
    return valueText(a.type, value, {
      options: optionsOf(a.config),
      actorName: (id) => names[id] ?? SOMEONE,
      recordName: records.text,
      ...(places === undefined ? {} : { decimal_places: places }),
    });
  };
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
