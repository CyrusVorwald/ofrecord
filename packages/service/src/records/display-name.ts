import { byCodeUnit } from "@ofrecord/engine";
import { type SQL, sql } from "drizzle-orm";
import type { OutboundEvent } from "../events.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A Record's display name (DECISIONS.md, a Record's display name is its first text value): the
 * value of the first `text` Attribute of its Object, not archived, in creation order, that holds one, on one
 * line, else the Case's own label. The Audit package names the Record by it, and every Case read titles the Case
 * by it.
 */

/** One value the Record holds, now or at the instant read, of a `text` Attribute of its Object. */
interface TextValue {
  attribute_id: string;
  value: unknown;
}

/** The value that titles the Record, over its Object's text Attributes' values: the first held. */
const titleValue = (values: readonly TextValue[]): TextValue | undefined =>
  values
    .filter((v) => typeof v.value === "string" && v.value.trim() !== "")
    .sort((a, b) => byCodeUnit(a.attribute_id, b.attribute_id))[0];

/** The Record's text: its title value on one line, or null. */
function recordText(values: readonly TextValue[]): string | null {
  const first = titleValue(values)?.value;
  return typeof first === "string" ? first.replace(/\s+/g, " ").trim() : null;
}

/** The rule itself: the Record's text, else the Case's own label. */
export const recordDisplayName = (values: readonly TextValue[], caseNumber: number): string =>
  recordText(values) ?? `Case ${caseNumber}`;

/**
 * The display names of a page of Cases' Records, read in one query: each Record's text values
 * active now, or at `asOf`, named by the one rule above. Answers the title of each Case given.
 */
export async function recordDisplayNames(
  tx: Tx,
  cases: readonly { record_id: string; number: number }[],
  asOf: Date | null,
): Promise<
  ((c: { record_id: string; number: number }) => string) & {
    text: (recordId: string) => string | null;
    /** The id of the Attribute whose value titles the Record, if one does. */
    attribute: (recordId: string) => string | undefined;
  }
> {
  // As of an instant, an Attribute archived since still names the Record.
  const held = asOf
    ? sql`v.active_from <= ${asOf} AND (v.active_until IS NULL OR v.active_until > ${asOf}) AND (a.archived_at IS NULL OR a.archived_at > ${asOf})`
    : sql`v.active_until IS NULL AND a.archived_at IS NULL`;
  const found =
    cases.length === 0
      ? []
      : await rows<TextValue & { record_id: string }>(
          tx,
          sql`SELECT v.record_id, v.attribute_id, v.value
                FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
               WHERE v.record_id = ANY(${uuidArray([...new Set(cases.map((c) => c.record_id))])})
                 AND a.type = 'text' AND a.object_id IS NOT NULL AND ${held}
               ORDER BY v.record_id, v.attribute_id, v.ordinal`,
        );
  const byRecord = new Map<string, TextValue[]>();
  for (const v of found) byRecord.set(v.record_id, [...(byRecord.get(v.record_id) ?? []), v]);
  const titleOf = (c: { record_id: string; number: number }) =>
    recordDisplayName(byRecord.get(c.record_id) ?? [], c.number);
  return Object.assign(titleOf, {
    text: (recordId: string) => recordText(byRecord.get(recordId) ?? []),
    attribute: (recordId: string) => titleValue(byRecord.get(recordId) ?? [])?.attribute_id,
  });
}

/**
 * Titles the cases `where` names, each of one Record, by its display name now, writing only those
 * whose title moved: after its values change, and when a repair finds an archived Attribute no
 * longer titles it. Answers the cases it retitled, for their `case.updated` events.
 */
export async function retitleCases(
  tx: Tx,
  recordId: string,
  where: SQL,
): Promise<{ id: string; project_id: string }[]> {
  const text = (await recordDisplayNames(tx, [{ record_id: recordId, number: 0 }], null)).text(
    recordId,
  );
  const title = sql`COALESCE(${text}, 'Case ' || number)`;
  return rows<{ id: string; project_id: string }>(
    tx,
    sql`UPDATE cases SET title = ${title} WHERE ${where} AND title IS DISTINCT FROM ${title} RETURNING id, project_id`,
  );
}

/**
 * `case.updated` for each case whose stored row changed outside a command (ADR 0011): its title,
 * or a repair of its requirements or its end, as `changed` names them.
 */
export const caseUpdated = (
  cases: readonly { id: string; project_id: string }[],
  changed: readonly ("title" | "requirements" | "final_state")[],
  options: { system?: true } = {},
): OutboundEvent[] =>
  cases.map((c) => ({
    type: "case.updated",
    subjectId: c.id,
    projectId: c.project_id,
    caseId: c.id,
    payload: { case_id: c.id, changed },
    ...options,
  }));
