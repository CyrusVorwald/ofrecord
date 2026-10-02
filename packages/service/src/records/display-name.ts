import { byCodeUnit } from "@ofrecord/engine";
import { type SQL, sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A Record's display name (DECISIONS.md, a Record's display name is its first text value): the
 * value of the first `text` Attribute of its Object, in creation order, that holds one, on one
 * line, else the Case's own label. The Audit package names the Record by it, and every Case read titles the Case
 * by it.
 */

/** One value the Record holds, now or at the instant read, of a `text` Attribute of its Object. */
interface TextValue {
  attribute_id: string;
  value: unknown;
}

/** The rule itself, over the Record's text values of its Object's text Attributes. */
export function recordDisplayName(values: readonly TextValue[], caseNumber: number): string {
  const held = values
    .filter((v) => typeof v.value === "string" && v.value.trim() !== "")
    .sort((a, b) => byCodeUnit(a.attribute_id, b.attribute_id));
  const first = held[0]?.value;
  return typeof first === "string" ? first.replace(/\s+/g, " ").trim() : `Case ${caseNumber}`;
}

/**
 * The display names of a page of Cases' Records, read in one query: each Record's text values
 * active now, or at `asOf`, named by the one rule above. Answers the title of each Case given.
 */
export async function recordDisplayNames(
  tx: Tx,
  cases: readonly { record_id: string; number: number }[],
  asOf: Date | null,
): Promise<(c: { record_id: string; number: number }) => string> {
  const interval = asOf
    ? sql`v.active_from <= ${asOf} AND (v.active_until IS NULL OR v.active_until > ${asOf})`
    : sql`v.active_until IS NULL`;
  const found =
    cases.length === 0
      ? []
      : await rows<TextValue & { record_id: string }>(
          tx,
          sql`SELECT v.record_id, v.attribute_id, v.value
                FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
               WHERE v.record_id = ANY(${uuidArray([...new Set(cases.map((c) => c.record_id))])})
                 AND v.case_id IS NULL AND a.type = 'text' AND a.object_id IS NOT NULL AND ${interval}
               ORDER BY v.record_id, v.attribute_id, v.ordinal`,
        );
  const byRecord = new Map<string, TextValue[]>();
  for (const v of found) byRecord.set(v.record_id, [...(byRecord.get(v.record_id) ?? []), v]);
  return (c) => recordDisplayName(byRecord.get(c.record_id) ?? [], c.number);
}

/**
 * The same rule in SQL, for a search over titles without reading each Record: the Record's first
 * text value now, of its Object's first `text` Attribute in creation order that holds one, else
 * the Case's own label. `c` is the Case row's alias.
 */
export const displayNameSql = (c: SQL): SQL =>
  sql`COALESCE((SELECT v.value #>> '{}'
                  FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
                 WHERE v.record_id = ${c}.record_id AND v.case_id IS NULL AND a.type = 'text'
                   AND a.object_id IS NOT NULL AND v.active_until IS NULL
                   AND jsonb_typeof(v.value) = 'string' AND v.value #>> '{}' ~ '\\S'
                 ORDER BY v.attribute_id, v.ordinal LIMIT 1), 'Case ' || ${c}.number)`;
