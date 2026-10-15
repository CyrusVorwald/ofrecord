import type { AttributeTypeName } from "@ofrecord/schemas/lists";
import { ATTRIBUTE_FIELD, attributeKind, type FieldKind } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import type { QueryTime, SqlField } from "./compile.ts";

/** An Attribute as a query reads it: what it is, whose it is, and whether it was archived. */
export interface QueryAttribute {
  id: string;
  slug: string;
  name: string;
  type: AttributeTypeName;
  is_multi_value: boolean;
  owner_kind: "object" | "process";
  object_id: string | null;
  process_id: string | null;
  archived: boolean;
  /** Its type's configuration: a choice's options, by which a filter's values are named. */
  config: Record<string, unknown>;
}

/** One stored value (`v.value`) as its kind compares it. */
const valueSql: Record<FieldKind, SQL> = {
  text: sql`COALESCE(v.value->>'e164', v.value #>> '{}')`,
  number: sql`(CASE WHEN jsonb_typeof(v.value) = 'number' THEN (v.value #>> '{}')::numeric ELSE (v.value->>'amount')::numeric END)`,
  date: sql`(v.value #>> '{}')`,
  instant: sql`(v.value #>> '{}')::timestamptz`,
  yes_no: sql`(v.value #>> '{}')::boolean`,
  choice: sql`(v.value->>'option_id')`,
  reference: sql`(v.value->>'record_id')`,
  person: sql`(v.value->>'actor_id')`,
  case: sql`NULL`,
};

/** A value row in force at the query's instant: current now, else open over it (data-model.md, rule 4). */
export const inForce = (env: QueryTime, alias = sql`v`): SQL =>
  env.asOf
    ? sql`${alias}.active_from <= ${env.at}::timestamptz AND (${alias}.active_until IS NULL OR ${alias}.active_until > ${env.at}::timestamptz)`
    : sql`${alias}.active_until IS NULL`;

/**
 * An Attribute as a field over a row: its values in force, held by the row's Record (`record`) for
 * an Object's Attribute, or by the Case (`caseId`) for a Process's own. Null for a type a query
 * cannot compare, an address.
 */
export function attributeField(
  a: QueryAttribute,
  owner: { record: SQL; caseId?: SQL },
): SqlField | null {
  const kind = attributeKind(a.type, a.is_multi_value);
  if (!kind) return null;
  const holder =
    a.owner_kind === "object"
      ? sql`v.record_id = ${owner.record}`
      : sql`v.case_id = ${owner.caseId ?? sql`NULL`}`;
  return {
    key: `${ATTRIBUTE_FIELD}${a.id}`,
    name: a.name,
    ...kind,
    valueSet: (env) => ({
      from: sql`FROM attribute_values v WHERE v.attribute_id = ${a.id}::uuid AND ${holder} AND ${inForce(env)}`,
      value: valueSql[kind.kind],
    }),
  };
}
