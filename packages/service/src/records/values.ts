import { uuidv7 } from "@ofrecord/db/ids";
import type { Fact, Scalar } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { invalid } from "../errors.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";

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
  config: Record<string, unknown>;
  archived_at: Date | string | null;
}

/** What a type needs to check a value: the field's name for messages and its configuration. */
export interface TypedField {
  name: string;
  type: string;
  config: Record<string, unknown>;
}

interface AttributeType {
  /** The stored shape of one element, or throws `invalid` naming the field. */
  check(value: unknown, field: TypedField): unknown;
  /** The literal the engine reads (DECISIONS.md, facts as literals); null when the type has none. */
  literal(value: unknown): Scalar | null;
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const bad = (field: TypedField, what: string) => invalid(`${field.name} must be ${what}.`);
const asString = (v: unknown): string | null => (typeof v === "string" ? v : null);

const text: AttributeType = {
  check(value, field) {
    if (typeof value !== "string") throw bad(field, "text");
    return value;
  },
  literal: asString,
};

const select: AttributeType = {
  check(value, field) {
    const options = (field.config.options as { id: string }[] | undefined) ?? [];
    const id = (value as { option_id?: unknown } | null)?.option_id;
    if (typeof id !== "string" || !options.some((o) => o.id === id)) {
      throw bad(field, "one of its options");
    }
    return { option_id: id };
  },
  literal: (v) => (v as { option_id: string }).option_id,
};

const reference = (key: "record_id" | "actor_id", what: string): AttributeType => ({
  check(value, field) {
    const id = (value as Record<string, unknown> | null)?.[key];
    if (typeof id !== "string") throw bad(field, what);
    return { [key]: id };
  },
  literal: (v) => (v as Record<string, string>)[key] ?? null,
});

/**
 * Every Attribute type (docs/data-model.md, Attribute types): how a value is checked before it is
 * stored and how it reduces to a literal for the engine. Adding a type is one entry here.
 */
export const attributeTypes = {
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
        return value;
      }
      throw bad(field, "a phone number");
    },
    literal: (v) => (typeof v === "string" ? v : ((v as { e164?: string }).e164 ?? null)),
  },
  number: {
    check(value, field) {
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad(field, "a number");
      return value;
    },
    literal: (v) => (typeof v === "number" ? v : null),
  },
  rating: {
    check(value, field) {
      const max = typeof field.config.max === "number" ? field.config.max : 5;
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > max) {
        throw bad(field, `a whole number up to ${max}`);
      }
      return value;
    },
    literal: (v) => (typeof v === "number" ? v : null),
  },
  currency: {
    check(value, field) {
      const v = value as { amount?: unknown; currency?: unknown } | null;
      if (
        !v ||
        typeof v !== "object" ||
        typeof v.amount !== "string" ||
        !/^-?\d+(\.\d+)?$/.test(v.amount) ||
        typeof v.currency !== "string"
      ) {
        throw bad(field, "an amount and a currency");
      }
      return { amount: v.amount, currency: v.currency };
    },
    literal: (v) => Number((v as { amount: string }).amount),
  },
  date: {
    check(value, field) {
      if (typeof value !== "string" || !isoDate.test(value)) throw bad(field, "a date");
      return value;
    },
    literal: asString,
  },
  timestamp: {
    check(value, field) {
      if (typeof value !== "string" || !isoTimestamp.test(value)) throw bad(field, "a time");
      return value;
    },
    literal: asString,
  },
  checkbox: {
    check(value, field) {
      if (typeof value !== "boolean") throw bad(field, "yes or no");
      return value;
    },
    literal: (v) => (typeof v === "boolean" ? v : null),
  },
  select,
  multi_select: select,
  location: {
    check(value, field) {
      if (!value || typeof value !== "object") throw bad(field, "an address");
      return value;
    },
    // Locations are not facts (DECISIONS.md).
    literal: () => null,
  },
  record_reference: reference("record_id", "a record"),
  actor_reference: reference("actor_id", "a person"),
} satisfies Record<string, AttributeType>;

export type AttributeTypeName = keyof typeof attributeTypes;
export const attributeTypeNames = Object.keys(attributeTypes) as [
  AttributeTypeName,
  ...AttributeTypeName[],
];

const typeOf = (field: TypedField): AttributeType => {
  const t = (attributeTypes as Record<string, AttributeType>)[field.type];
  if (!t) throw bad(field, "a supported value");
  return t;
};

export const attributeColumns = sql`id, object_id, process_id, slug, name, type, is_required, is_unique, is_multi_value, is_builtin, config, archived_at`;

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

/** The elements to store for one Attribute: an array for multi-value Attributes, else one element or none. */
export function checkValue(a: AttributeDef, value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (a.is_multi_value) {
    if (!Array.isArray(value)) throw invalid(`${a.name} takes a list of values.`);
    return value.map((v) => checkElement(a, v));
  }
  return [checkElement(a, value)];
}

export interface SetValuesInput {
  organizationId: string;
  projectId: string | null;
  owner: { record_id: string } | { case_id: string };
  attributes: AttributeDef[];
  values: Record<string, unknown>;
  actorId: string;
  channel: string;
  historyId?: string;
  now: Date;
  /** The id of the first row written, when the caller minted it beforehand. */
  firstValueId?: string;
}

/** Applies rules 1, 5, and 6; returns the slugs whose value changed and the new row ids. */
export async function setValues(
  tx: Tx,
  input: SetValuesInput,
): Promise<{ changed: string[]; valueIds: string[] }> {
  const bySlug = new Map(input.attributes.map((a) => [a.slug, a]));
  const changed: string[] = [];
  const valueIds: string[] = [];
  const ownerColumn = "record_id" in input.owner ? sql`record_id` : sql`case_id`;
  const ownerId = "record_id" in input.owner ? input.owner.record_id : input.owner.case_id;
  for (const [slug, raw] of Object.entries(input.values)) {
    const a = bySlug.get(slug);
    if (!a) throw invalid(`There is no attribute named ${slug}.`);
    if (a.archived_at) throw invalid(`${a.name} is archived.`);
    const elements = checkValue(a, raw);
    if (a.is_required && elements.length === 0) throw invalid(`${a.name} is required.`);
    const current = await rows<{ id: string; value: unknown; ordinal: number }>(
      tx,
      sql`SELECT id, value, ordinal FROM attribute_values
           WHERE attribute_id = ${a.id} AND ${ownerColumn} = ${ownerId} AND active_until IS NULL ORDER BY ordinal`,
    );
    const same =
      current.length === elements.length &&
      current.every((c, i) => JSON.stringify(c.value) === JSON.stringify(elements[i]));
    if (same) continue;
    changed.push(slug);
    if (current.length) {
      await tx.execute(
        sql`UPDATE attribute_values SET active_until = ${input.now}
             WHERE attribute_id = ${a.id} AND ${ownerColumn} = ${ownerId} AND active_until IS NULL`,
      );
    }
    for (const [ordinal, element] of elements.entries()) {
      const id =
        ordinal === 0 && input.firstValueId && valueIds.length === 0
          ? input.firstValueId
          : uuidv7();
      valueIds.push(id);
      await tx.execute(
        sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, ${ownerColumn}, value, ordinal, active_from, channel, history_id, created_by_actor_id)
            VALUES (${id}, ${input.organizationId}, ${input.projectId}, ${a.id}, ${ownerId}, ${jsonb(element)}, ${ordinal}, ${input.now}, ${input.channel}, ${input.historyId ?? null}, ${input.actorId})`,
      );
    }
  }
  return { changed, valueIds };
}

/** Current (or as-of) values of one owner, keyed by Attribute slug; a multi-value Attribute is an array. */
export async function readValues(
  tx: Tx,
  owner: { record_id: string } | { case_id: string },
  attributes: AttributeDef[],
  asOf: Date | null,
): Promise<Record<string, unknown>> {
  const ownerColumn = "record_id" in owner ? sql`record_id` : sql`case_id`;
  const ownerId = "record_id" in owner ? owner.record_id : owner.case_id;
  const interval = asOf
    ? sql`active_from <= ${asOf} AND (active_until IS NULL OR active_until > ${asOf})`
    : sql`active_until IS NULL`;
  const found = await rows<{ attribute_id: string; value: unknown; ordinal: number }>(
    tx,
    sql`SELECT attribute_id, value, ordinal FROM attribute_values
         WHERE ${ownerColumn} = ${ownerId} AND ${interval} ORDER BY attribute_id, ordinal`,
  );
  const out: Record<string, unknown> = {};
  for (const a of attributes) {
    const mine = found.filter((v) => v.attribute_id === a.id).map((v) => v.value);
    out[a.slug] = a.is_multi_value ? mine : (mine[0] ?? null);
  }
  return out;
}

/** Facts reach the engine as literals (DECISIONS.md); arrays for multi-value Attributes; null when unset. */
export function toLiteral(a: AttributeDef, value: unknown): Fact {
  const type = (attributeTypes as Record<string, AttributeType>)[a.type];
  const element = (v: unknown): Scalar | null =>
    v === null || v === undefined || !type ? null : type.literal(v);
  if (a.is_multi_value) {
    return (Array.isArray(value) ? value : []).map(element).filter((x): x is Scalar => x !== null);
  }
  return element(value);
}
