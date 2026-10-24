import type { InsightBucket } from "@ofrecord/schemas/insights";
import type { QuerySubject } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import { invalid } from "../errors.ts";
import type { QueryEnv, SqlField } from "../query/compile.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/**
 * The rows an Insight reads (docs/api-surface.md, Insights): each row of its subject that the list's
 * case query and the measure's own conditions keep, with the value of its slice and its segment.
 * A slice or a segment is a field of the case query, read by that field's own SQL (`column`, or the
 * set of values it holds), so the condition that drills into a group keeps exactly its rows.
 */

export type InsightSubject = Exclude<QuerySubject, "records">;

/** One row: its id, its Case, its Requirement and Decision entry, when it is dated, and its keys. */
export interface InsightRow {
  id: string;
  case_id: string;
  case_number: number;
  case_title: string;
  requirement_id: string | null;
  history_id: string | null;
  dated: Date;
  slice: string[];
  segment: string | null;
  opened: string | null;
  closed: string | null;
}

/** Each subject's rows, aliased as the case query names them. */
const subjects: Record<
  InsightSubject,
  { from: SQL; id: SQL; requirement: SQL; history: SQL; dated: SQL }
> = {
  cases: {
    from: sql`cases c`,
    id: sql`c.id`,
    requirement: sql`NULL::text`,
    history: sql`NULL::uuid`,
    dated: sql`c.started_at`,
  },
  requirements: {
    from: sql`case_requirements cr JOIN cases c ON c.id = cr.case_id`,
    id: sql`cr.id`,
    requirement: sql`cr.requirement_id`,
    history: sql`NULL::uuid`,
    dated: sql`cr.opened_at`,
  },
  decisions: {
    from: sql`decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id JOIN cases c ON c.id = d.case_id`,
    id: sql`d.id`,
    requirement: sql`cr.requirement_id`,
    history: sql`d.history_id`,
    dated: sql`d.occurred_at`,
  },
};

/** A subject's rows as a FROM clause, for a count over them. */
export const subjectFrom = (subject: InsightSubject) => subjects[subject].from;

/** The local day a bucket of an instant or a date starts on, in the zone dates count in. */
function bucketOf(field: SqlField, value: SQL, bucket: InsightBucket, env: QueryEnv): SQL {
  const local =
    field.kind === "date"
      ? sql`(${value})::date::timestamp`
      : sql`((${value})::timestamptz AT TIME ZONE ${env.timeZone})`;
  return sql`to_char(date_trunc(${bucket}, ${local}), 'YYYY-MM-DD')`;
}

/** A field's values on a row as a text array: one column, a set, or its date bucket. */
function keysOf(field: SqlField, env: QueryEnv, bucket: InsightBucket | null): SQL {
  if (field.column) {
    const value = field.column(env);
    const text = bucket ? bucketOf(field, value, bucket, env) : sql`(${value})::text`;
    return sql`ARRAY[${text}]`;
  }
  if (field.valueSet) {
    const { from, value } = field.valueSet(env);
    return sql`ARRAY(SELECT DISTINCT (${value})::text ${from})`;
  }
  throw invalid(`${field.name} has no one value to slice by.`);
}

/** What a read of the rows names besides the filter: the slice, the segment, a burn-up's two dates. */
export interface RowsQuery {
  subject: InsightSubject;
  where: SQL;
  env: QueryEnv;
  slice: { field: SqlField; bucket: InsightBucket | null } | null;
  segment: SqlField | null;
  /** Opened and closed, each the bucket it falls in: a burn-up's. */
  burnUp: { opened: SqlField; closed: SqlField; bucket: InsightBucket } | null;
  since: Date | null;
  /**
   * The Drafts on the Cases instead of the Cases (Draft outcomes): each Draft resolved in the
   * window by the instant, dated by when, its segment what became of it.
   */
  drafts?: { at: Date; outcomes: readonly string[] | null };
}

/**
 * The rows of a subject the query keeps, with their keys, as one SELECT: what an Insight counts in
 * SQL (`aggregate.ts`) and what the engine reads beside the history (`readRows`).
 */
export function rowsSelect(q: RowsQuery): SQL {
  const s = subjects[q.subject];
  const slice = q.slice ? keysOf(q.slice.field, q.env, q.slice.bucket) : sql`ARRAY['']`;
  const dates = q.burnUp
    ? sql`(${keysOf(q.burnUp.opened, q.env, q.burnUp.bucket)})[1] AS opened,
          (${keysOf(q.burnUp.closed, q.env, q.burnUp.bucket)})[1] AS closed`
    : sql`NULL::text AS opened, NULL::text AS closed`;
  if (q.drafts) {
    const outcomes = q.drafts.outcomes
      ? sql`AND o.outcome = ANY(${textArray(q.drafts.outcomes)})`
      : sql``;
    const since = q.since ? sql`AND o.resolved_at > ${q.since}` : sql``;
    return sql`SELECT o.draft_id AS id, c.id AS case_id, c.number AS case_number, c.title AS case_title,
                      NULL::text AS requirement_id, NULL::uuid AS history_id, o.resolved_at AS dated,
                      COALESCE(${slice}, '{}') AS slice, o.outcome AS segment, ${dates}
                 FROM cases c JOIN draft_outcomes o ON o.case_id = c.id
                WHERE ${q.where} AND o.resolved_at <= ${q.drafts.at} ${since} ${outcomes}`;
  }
  const segment = q.segment ? sql`(${keysOf(q.segment, q.env, null)})[1]` : sql`NULL::text`;
  const since = q.since ? sql`AND ${s.dated} > ${q.since}` : sql``;
  return sql`SELECT ${s.id} AS id, c.id AS case_id, c.number AS case_number, c.title AS case_title,
                    ${s.requirement} AS requirement_id, ${s.history} AS history_id, ${s.dated} AS dated,
                    COALESCE(${slice}, '{}') AS slice, ${segment} AS segment, ${dates}
               FROM ${s.from}
              WHERE ${q.where} ${since}`;
}

/** The rows of a subject the query keeps, with their keys, oldest first. */
export function readRows(tx: Tx, q: RowsQuery): Promise<InsightRow[]> {
  return rows<InsightRow>(tx, sql`SELECT * FROM (${rowsSelect(q)}) r ORDER BY r.dated, r.id`);
}
