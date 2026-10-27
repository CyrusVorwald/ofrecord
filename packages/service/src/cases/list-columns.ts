import { attributeRef } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import { inForce } from "../query/attributes.ts";
import type { QueryCatalog } from "../query/index.ts";
import { valueTexter } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * The values in force of `attributes` the cases hold, their Record's or their own, at the list's
 * instant, in order: what a column shows, and what a list's export writes (wave 7, RL-1).
 */
export function heldValues(
  ctx: OperationContext,
  cases: readonly { id: string }[],
  attributes: readonly { id: string }[],
  asOf: Date | null,
) {
  const time = { at: asOf ?? ctx.now, asOf: asOf !== null };
  return rows<{ case_id: string; attribute_id: string; value: unknown }>(
    ctx.tx,
    sql`SELECT c.id AS case_id, v.attribute_id::text AS attribute_id, v.value
          FROM cases c JOIN attribute_values v
            ON (v.record_id = c.record_id OR v.case_id = c.id) AND ${inForce(time)}
         WHERE c.id = ANY(${uuidArray(cases.map((c) => c.id))})
           AND v.attribute_id = ANY(${uuidArray(attributes.map((a) => a.id))})
         ORDER BY c.id, v.attribute_id, v.ordinal`,
  );
}

/**
 * The values a case list's Attribute columns show (design 4.2), each as a person reads it, at the
 * list's instant: by Case id, then by `attribute:<id>`. A Case with no value has no entry.
 */
export async function columnValues(
  ctx: OperationContext,
  cases: readonly { id: string; record_id: string }[],
  columns: readonly string[],
  catalog: QueryCatalog,
  asOf: Date | null,
): Promise<Map<string, Record<string, string>>> {
  const shown = columns.flatMap((key) =>
    catalog.attributes.filter((a) => a.id === attributeRef(key)),
  );
  const out = new Map<string, Record<string, string>>();
  if (cases.length === 0 || shown.length === 0) return out;
  const held = await heldValues(ctx, cases, shown, asOf);
  const typeOf = new Map(shown.map((a) => [a.id, a]));
  const grouped = new Map<string, unknown[]>();
  for (const h of held) {
    const key = `${h.case_id} ${h.attribute_id}`;
    grouped.set(key, [...(grouped.get(key) ?? []), h.value]);
  }
  const textOf = await valueTexter(
    ctx.tx,
    held.map((h) => ({ type: typeOf.get(h.attribute_id)?.type ?? "text", value: h.value })),
    asOf,
  );
  for (const [key, values] of grouped) {
    const [caseId = "", attributeId = ""] = key.split(" ");
    const a = typeOf.get(attributeId);
    if (!a) continue;
    const text = textOf(a, a.is_multi_value || a.type === "multi_select" ? values : values[0]);
    if (text) out.set(caseId, { ...out.get(caseId), [`attribute:${attributeId}`]: text });
  }
  return out;
}
