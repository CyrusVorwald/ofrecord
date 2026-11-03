import { type SQL, sql } from "drizzle-orm";
import type { OutboundEvent } from "../events.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A Record's display name (DECISIONS.md, a Record's display name is its first text value): the
 * value of the Attribute its Object names records by (its naming in force, `object_namings`, wave 7) when one is
 * chosen, else of the first `text` or `record_reference` Attribute of its Object, not archived, in
 * creation order, that holds one, on one line, else the Case's own label. A reference reads as the
 * display name of the Record it names, one hop. The Audit package names the Record by it, and every
 * Case read titles the Case by it.
 */

/**
 * Whether an Attribute (`a`, a column of its id's table) was archived at `at`, by its archive
 * periods, which a restore closes and never removes (final review M1): the period's start when it
 * was, else null.
 */
export const archivedAt = (a: SQL, at: Date | SQL) =>
  sql`(SELECT p.archived_from FROM attribute_archive_periods p
        WHERE p.attribute_id = ${a}.id AND p.archived_from <= ${at}
          AND (p.archived_until IS NULL OR p.archived_until > ${at})
        ORDER BY p.archived_from DESC LIMIT 1)`;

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
        : sql`SELECT 1 FROM object_namings n WHERE n.object_id = ${a}.object_id AND n.active_until IS NULL AND n.attribute_id IS NOT NULL AND n.attribute_id <> ${a}.id`
    })
    AND ${
      asOf
        ? sql`${v}.active_from <= ${asOf} AND (${v}.active_until IS NULL OR ${v}.active_until > ${asOf}) AND ${archivedAt(a, asOf)} IS NULL`
        : sql`${v}.active_until IS NULL AND ${a}.archived_at IS NULL`
    }`;

/**
 * White space as JavaScript's `\s` has it, in escapes Postgres's regular expressions read, so a
 * name folds the same on every database: `\s` there follows the database's locale, under which a
 * no-break space may or may not count (quality B-6).
 */
export const SPACE =
  "[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";
/** A constant pattern as SQL text, not a parameter, so the same name in a SELECT and its GROUP BY is one expression. */
const pattern = (p: string) => sql.raw(`'${p}'`);

/** Text `text` on one line: each run of white space one space, none at either end. */
const oneLine = (text: SQL) =>
  sql`btrim(regexp_replace(${text}, ${pattern(`${SPACE}+`)}, ' ', 'g'), ' ')`;

/**
 * The value that titles Record `record`, as `v` of Attribute `a`: the first held, by its
 * Attribute's creation order (a v7 id), text that is not all white space or a reference. The FROM,
 * WHERE, and order of a query that reads at most that one row.
 */
const firstTitleValue = (record: SQL, v: SQL, a: SQL, asOf: Date | null) =>
  sql`FROM attribute_values ${v} JOIN attributes ${a} ON ${a}.id = ${v}.attribute_id
     WHERE ${v}.record_id = ${record} AND ${titling(v, a, asOf)}
       AND ((jsonb_typeof(${v}.value) = 'string' AND ${v}.value #>> '{}' !~ ${pattern(`^${SPACE}*$`)})
         OR jsonb_typeof(${v}.value -> 'record_id') = 'string')
     ORDER BY ${v}.attribute_id, ${v}.ordinal LIMIT 1`;

/** Value `v` as text when it is text, else null. */
const textOf = (v: SQL) =>
  sql`CASE WHEN jsonb_typeof(${v}.value) = 'string' THEN ${v}.value #>> '{}' END`;

/**
 * The display name of Record `record`, now or at `asOf`, one line and trimmed, else null
 * (docs/api-surface.md, `list-records` `q`), the one rule every read names a Record by, so a search
 * pages with its list. The first title value on one line, else, for a reference, the first title
 * value of the Record it names when that is text, whose own references are not followed; read under
 * the caller's row security, so a Record they cannot see names nothing.
 */
export function displayNameOf(record: SQL, asOf: Date | null): SQL {
  const [v, a, w, b] = [sql`v`, sql`a`, sql`w`, sql`b`];
  const named = sql`(SELECT ${textOf(w)} ${firstTitleValue(sql`(${v}.value ->> 'record_id')::uuid`, w, b, asOf)})`;
  return sql`(SELECT ${oneLine(sql`COALESCE(${textOf(v)}, ${named})`)} ${firstTitleValue(record, v, a, asOf)})`;
}

/**
 * The Records' display names now, or at `asOf`, in one query by `displayNameOf`: each Record's
 * name, else null, the Attribute whose value titles it, and the Record a reference that titles it
 * names. A Case is titled by its Record's name, else its own label (`caseLabel`).
 */
export async function recordNames(tx: Tx, recordIds: readonly string[], asOf: Date | null) {
  const ids = [...new Set(recordIds)];
  const found =
    ids.length === 0
      ? []
      : await rows<{
          id: string;
          text: string | null;
          attribute_id: string | null;
          reference_id: string | null;
        }>(
          tx,
          sql`SELECT r.id, ${displayNameOf(sql`r.id`, asOf)} AS text, t.attribute_id, t.reference_id
                FROM unnest(${uuidArray(ids)}) AS r(id)
                LEFT JOIN LATERAL (SELECT v.attribute_id, v.value ->> 'record_id' AS reference_id
                                     ${firstTitleValue(sql`r.id`, sql`v`, sql`a`, asOf)}) t ON true`,
        );
  const byId = new Map(found.map((f) => [f.id, f]));
  return {
    text: (recordId: string): string | null => byId.get(recordId)?.text ?? null,
    /** The id of the Attribute whose value titles the Record, if one does. */
    attribute: (recordId: string): string | undefined =>
      byId.get(recordId)?.attribute_id ?? undefined,
    /** The Record a reference that titles the Record names, if one does. */
    reference: (recordId: string): string | null => byId.get(recordId)?.reference_id ?? null,
  };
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
  const title = sql`COALESCE(${displayNameOf(sql`${recordId}::uuid`, null)}, 'Case ' || number)`;
  return rows<{ id: string; project_id: string }>(
    tx,
    sql`UPDATE cases SET title = ${title} WHERE ${where} AND title IS DISTINCT FROM ${title} RETURNING id, project_id`,
  );
}

/**
 * `case.updated` for each case whose stored row changed outside a command (ADR 0011): its title,
 * or a repair of its requirements, its end, or its active Stages, as `changed` names them.
 */
export const caseUpdated = (
  cases: readonly { id: string; project_id: string }[],
  changed: readonly ("title" | "requirements" | "final_state" | "stages")[],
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
    /\s/.test(like) ? oneLine(sql`${v}.value #>> '{}'`) : sql`(${v}.value #>> '{}')`;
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
