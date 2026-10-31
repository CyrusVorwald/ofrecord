import { caseLabel } from "@ofrecord/engine";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { type SQL, sql } from "drizzle-orm";
import type { OutboundEvent } from "../events.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A Record's display name (DECISIONS.md, a Record's display name is its first text value): the
 * value of the Attribute its Object names records by (`title_attribute_id`, wave 7) when one is
 * chosen, else of the first `text` or `record_reference` Attribute of its Object, not archived, in
 * creation order, that holds one, on one line, else the Case's own label. A reference reads as the
 * display name of the Record it names, one hop. The Audit package names the Record by it, and every
 * Case read titles the Case by it.
 */

/** One value the Record holds, now or at the instant read, of a `text` or `record_reference` Attribute. */
interface TitleValue {
  attribute_id: string;
  value: unknown;
}

/** The Record a reference value names, or null. */
const referenced = (value: unknown): string | null => {
  const id = (value as { record_id?: unknown } | null)?.record_id;
  return typeof id === "string" ? id : null;
};

/** The value that titles the Record: the first held, by its Attribute's creation order. */
const titleValue = (values: readonly TitleValue[]): TitleValue | undefined =>
  values
    .filter((v) => (typeof v.value === "string" && v.value.trim() !== "") || referenced(v.value))
    .sort((a, b) => byCodeUnit(a.attribute_id, b.attribute_id))[0];

/** The Record's text: its title value on one line, a reference by `named`, or null. */
function recordText(
  values: readonly TitleValue[],
  named: (recordId: string) => string | null = () => null,
): string | null {
  const first = titleValue(values)?.value;
  if (typeof first === "string") return first.replace(/\s+/g, " ").trim();
  const target = referenced(first);
  return target ? named(target) : null;
}

/** The rule itself: the Record's text, else the Case's own label. */
export const recordDisplayName = (
  values: readonly TitleValue[],
  caseNumber: number,
  named?: (recordId: string) => string | null,
): string => recordText(values, named) ?? caseLabel(caseNumber);

/**
 * Whether value `v` of Attribute `a` is held now, or at `asOf`, among the Attributes that may title
 * a Record: the one its Object chose, else any text or record Attribute. As of an instant, an
 * Attribute archived since still names the Record, and the choice is the one in force then
 * (`object_namings`, wave 7).
 */
const titling = (v: SQL, a: SQL, asOf: Date | null) =>
  sql`${a}.type IN ('text', 'record_reference') AND ${a}.object_id IS NOT NULL
    AND NOT EXISTS (${
      asOf
        ? sql`SELECT 1 FROM object_namings n WHERE n.object_id = ${a}.object_id AND n.attribute_id IS NOT NULL AND n.attribute_id <> ${a}.id
                AND n.active_from <= ${asOf} AND (n.active_until IS NULL OR n.active_until > ${asOf})`
        : sql`SELECT 1 FROM objects o WHERE o.id = ${a}.object_id AND o.title_attribute_id IS NOT NULL AND o.title_attribute_id <> ${a}.id`
    })
    AND ${
      asOf
        ? sql`${v}.active_from <= ${asOf} AND (${v}.active_until IS NULL OR ${v}.active_until > ${asOf}) AND (${a}.archived_at IS NULL OR ${a}.archived_at > ${asOf})`
        : sql`${v}.active_until IS NULL AND ${a}.archived_at IS NULL`
    }`;

/** The title values the Records hold, now or at `asOf`, by Record. */
async function titleValues(tx: Tx, recordIds: readonly string[], asOf: Date | null) {
  const found =
    recordIds.length === 0
      ? []
      : await rows<TitleValue & { record_id: string }>(
          tx,
          sql`SELECT v.record_id, v.attribute_id, v.value
                FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
               WHERE v.record_id = ANY(${uuidArray([...new Set(recordIds)])})
                 AND ${titling(sql`v`, sql`a`, asOf)}
               ORDER BY v.record_id, v.attribute_id, v.ordinal`,
        );
  const byRecord = new Map<string, TitleValue[]>();
  for (const v of found) byRecord.set(v.record_id, [...(byRecord.get(v.record_id) ?? []), v]);
  return byRecord;
}

/**
 * The display names of a page of Cases' Records, read in two queries: each Record's title values
 * active now, or at `asOf`, then those of the Records their references name, at the same instant,
 * whose own references are not followed. Answers the title of each Case given.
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
    /** The Record a reference that titles the Record names, if one does. */
    reference: (recordId: string) => string | null;
  }
> {
  const byRecord = await titleValues(
    tx,
    cases.map((c) => c.record_id),
    asOf,
  );
  const targets = [...byRecord.values()].flatMap((v) => referenced(titleValue(v)?.value) ?? []);
  const byTarget = await titleValues(tx, targets, asOf);
  const named = (recordId: string) => recordText(byTarget.get(recordId) ?? []);
  const titleOf = (c: { record_id: string; number: number }) =>
    recordDisplayName(byRecord.get(c.record_id) ?? [], c.number, named);
  return Object.assign(titleOf, {
    text: (recordId: string) => recordText(byRecord.get(recordId) ?? [], named),
    attribute: (recordId: string) => titleValue(byRecord.get(recordId) ?? [])?.attribute_id,
    reference: (recordId: string) => referenced(titleValue(byRecord.get(recordId) ?? [])?.value),
  });
}

/**
 * The value that titles Record `record`, as `titleValue` picks it, as `v` of Attribute `a`: the
 * FROM, WHERE, and order of a query that reads at most that one row.
 */
const firstTitleValue = (record: SQL, v: SQL, a: SQL, asOf: Date | null) =>
  sql`FROM attribute_values ${v} JOIN attributes ${a} ON ${a}.id = ${v}.attribute_id
     WHERE ${v}.record_id = ${record} AND ${titling(v, a, asOf)}
       AND ((jsonb_typeof(${v}.value) = 'string' AND ${v}.value #>> '{}' ~ '\\S')
         OR jsonb_typeof(${v}.value -> 'record_id') = 'string')
     ORDER BY ${v}.attribute_id, ${v}.ordinal LIMIT 1`;

/** Value `v` as text when it is text, else null. */
const textOf = (v: SQL) =>
  sql`CASE WHEN jsonb_typeof(${v}.value) = 'string' THEN ${v}.value #>> '{}' END`;

/**
 * The display name of Record `record`, now or at `asOf`, one line and trimmed, else null
 * (docs/api-surface.md, `list-records` `q`): `recordText`'s rule in SQL, so a search pages with its
 * list. The first title value on one line, else, for a reference, the first title value of the
 * Record it names when that is text; read under the caller's row security, as `recordDisplayNames`
 * reads, so a Record they cannot see names nothing. records.test.ts holds the search to the titles
 * `list-records` answers.
 */
export function displayNameOf(record: SQL, asOf: Date | null): SQL {
  const [v, a, w, b] = [sql`v`, sql`a`, sql`w`, sql`b`];
  const named = sql`(SELECT ${textOf(w)} ${firstTitleValue(sql`(${v}.value ->> 'record_id')::uuid`, w, b, asOf)})`;
  return sql`(SELECT btrim(regexp_replace(COALESCE(${textOf(v)}, ${named}), '\\s+', ' ', 'g'))
                ${firstTitleValue(record, v, a, asOf)})`;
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
  // Holds the Object's row while it titles, so a change of the naming attribute waits for this
  // write, and this write, once that change commits, reads the new choice; that change's own jobs
  // then title the case again (records/index.ts, `changeNaming`).
  await tx.execute(
    sql`SELECT 1 FROM objects WHERE id = (SELECT object_id FROM records WHERE id = ${recordId}) FOR SHARE`,
  );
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

/**
 * The Records of the Objects `objects` (a query of their ids) whose display name now may contain
 * the ILIKE pattern `like` (`containing`): those holding a current text value of their own
 * Object's that contains it on one line, and those holding a current reference whose Record holds
 * such a value. A superset of the Records the name matches, read from the values set-wise by
 * attribute, so a search checks `displayNameOf` for these alone and never builds every Record's
 * name (end of wave 7). Read under the caller's row security, as the name is. Only for the name
 * now: as of an instant the values then decide.
 */
export const mayBeNamed = (like: string, objects: SQL): SQL => {
  // A pattern without white space matches the text as stored wherever it matches it on one line,
  // so only one with a space pays for the line's folding.
  const text = (v: SQL) =>
    /\s/.test(like)
      ? sql`btrim(regexp_replace(${v}.value #>> '{}', '\\s+', ' ', 'g'))`
      : sql`(${v}.value #>> '{}')`;
  const of = (type: string) =>
    sql`ARRAY(SELECT a.id FROM attributes a WHERE a.object_id = ANY(ARRAY(${objects})) AND a.type = ${type})`;
  return sql`(
  SELECT v.record_id FROM attribute_values v
   WHERE v.active_until IS NULL AND v.attribute_id = ANY(${of("text")})
     AND jsonb_typeof(v.value) = 'string' AND ${text(sql`v`)} ILIKE ${like}
  UNION
  -- Only for an Object with a reference attribute: Postgres reads the test once and skips the scan.
  SELECT v.record_id FROM attribute_values v
   WHERE EXISTS (SELECT 1 FROM attributes a WHERE a.object_id = ANY(ARRAY(${objects})) AND a.type = 'record_reference')
     AND v.active_until IS NULL AND v.attribute_id = ANY(${of("record_reference")})
     AND EXISTS (SELECT 1 FROM attribute_values w
                  WHERE w.record_id = v.reference_record_id AND w.active_until IS NULL
                    AND jsonb_typeof(w.value) = 'string' AND ${text(sql`w`)} ILIKE ${like}))`;
};
