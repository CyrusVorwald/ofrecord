import type { InsightBucket } from "@ofrecord/schemas/insights";
import { OTHER_GROUP } from "@ofrecord/schemas/insights";
import { type SQL, sql } from "drizzle-orm";
import { exactlyOne, type Tx } from "../session/index.ts";
import { type RowsQuery, rowsSelect } from "./rows.ts";

/**
 * A count measure aggregated in Postgres (DECISIONS.md, Insights; R2-1): the rows `rowsSelect`
 * keeps are counted by group and segment where they lie, so the process holds the answer, a few
 * kilobytes, never the rows. One statement reads every part, so the counts, a burn-up's series, the
 * rows' digest, the points, and a run's ids come from one snapshot. A row of several keys counts in each of its
 * groups, as the engine's `groupItems` counts it; with `fold`, the largest keys are kept, tied by
 * key in code-point order (`COLLATE "C"`, as the engine's `bySize`), and a row with a key none of
 * which is kept is "Other".
 */

/** One row behind the reading, as the answer's points list it. */
export interface PointRow {
  id: string;
  case_id: string;
  case_number: number;
  case_title: string;
  requirement_id: string | null;
  keys: string[];
  segment: string | null;
  dated: string;
}

export interface Aggregate {
  /** Each group's count by segment, after the fold; a null segment is a row with none. */
  cells: { key: string; segment: string | null; count: number }[];
  /** How many rows hold each segment, each once, after the fold: the segments' order by size. */
  segmentSizes: { key: string; count: number }[];
  total: number;
  /** How many Cases the rows are on. */
  cases: number;
  /** SHA-256 of the rows' ids in uuid order, joined by commas, taken over the rows themselves. */
  digest: string;
  /** The newest rows, one more than `points` asks, so a caller can tell they were cut. */
  points: PointRow[];
  /** Whether a row's own key or segment is `OTHER_GROUP`, which the answer could not tell apart. */
  collides: boolean;
  /** Every row's id, in uuid order, when a run keeps them. */
  ids: string[] | null;
  /** A burn-up's buckets, each with how many had opened and closed by its end; none for a count. */
  series: { key: string; opened: number; closed: number }[];
}

/** A burn-up's bucket, the bucket the instant falls in, and how many buckets it draws at most. */
interface BurnUp {
  bucket: InsightBucket;
  last: string;
  max: number;
}

export interface AggregateQuery {
  rows: RowsQuery;
  fold: { groups: boolean; segments: boolean; cap: number };
  points: number;
  keep: boolean;
  burnUp: BurnUp | null;
}

/**
 * A row's keys, each once, the empty key for none or for a null: a set of values may hold both a
 * null and an empty text, which are one key, as the engine's `Set` of a row's groups counts them.
 */
const rowKeys = sql`ARRAY(SELECT DISTINCT COALESCE(x, '') FROM unnest(CASE WHEN cardinality(r.slice) = 0 THEN ARRAY[''] ELSE r.slice END) AS x)`;

/** Counts a reading's rows by group and segment, and a burn-up's series, in one statement. */
export function aggregate(tx: Tx, q: AggregateQuery): Promise<Aggregate> {
  const limit = (folds: boolean) => (folds ? sql`LIMIT ${q.fold.cap}` : sql``);
  const kept = (folds: boolean, key: SQL, top: SQL) =>
    folds ? sql`(${key} = ANY((SELECT keys FROM ${top})::text[]))` : sql`true`;
  // Per row, an array filter: measured on 200,000 rows of two keys, 0.18 s, against 0.26 s for an
  // aggregate per row and 0.47 s grouped over every (row, key).
  const shownKeys = q.fold.groups
    ? sql`COALESCE(NULLIF(ARRAY(SELECT k FROM unnest(${rowKeys}) AS u(k) WHERE k = '' OR ${kept(true, sql`k`, sql`top`)}), '{}'),
                   ARRAY[${OTHER_GROUP}::text])`
    : rowKeys;
  return exactlyOne<Aggregate>(
    tx,
    sql`WITH r AS MATERIALIZED (${rowsSelect(q.rows)}),
          top AS (SELECT COALESCE(array_agg(key), '{}') AS keys FROM (
                    SELECT k AS key FROM r, unnest(${rowKeys}) AS u(k) WHERE k <> '' GROUP BY k
                     ORDER BY count(*) DESC, k COLLATE "C" ${limit(q.fold.groups)}) t),
          segtop AS (SELECT COALESCE(array_agg(segment), '{}') AS keys FROM (
                    SELECT segment FROM r WHERE segment IS NOT NULL
                     GROUP BY 1 ORDER BY count(*) DESC, segment COLLATE "C" ${limit(q.fold.segments)}) t),
          shown AS (
            SELECT r.*, ${shownKeys} AS keys,
                   CASE WHEN r.segment IS NULL OR ${kept(q.fold.segments, sql`r.segment`, sql`segtop`)}
                        THEN r.segment ELSE ${OTHER_GROUP}::text END AS shown_segment
              FROM r)
        SELECT (SELECT count(*)::int FROM r) AS total,
               (SELECT count(DISTINCT case_id)::int FROM r) AS cases,
               (SELECT encode(sha256(convert_to(COALESCE(string_agg(id::text, ',' ORDER BY id), ''), 'UTF8')), 'hex') FROM r) AS digest,
               (SELECT COALESCE(json_agg(json_build_object('key', g.key, 'segment', g.segment, 'count', g.n)), '[]')
                  FROM (SELECT k.key, s.shown_segment AS segment, count(*)::int AS n
                          FROM shown s, unnest(s.keys) AS k(key) GROUP BY 1, 2) g) AS cells,
               (SELECT COALESCE(json_agg(json_build_object('key', g.key, 'count', g.n)), '[]')
                  FROM (SELECT shown_segment AS key, count(*)::int AS n FROM shown
                         WHERE shown_segment IS NOT NULL AND shown_segment <> ${OTHER_GROUP} GROUP BY 1) g) AS "segmentSizes",
               (SELECT COALESCE(json_agg(json_build_object('id', p.id, 'case_id', p.case_id, 'case_number', p.case_number,
                         'case_title', p.case_title, 'requirement_id', p.requirement_id, 'keys', p.keys,
                         'segment', p.shown_segment, 'dated', p.dated) ORDER BY p.dated DESC NULLS LAST, p.id), '[]')
                  FROM (SELECT * FROM shown ORDER BY dated DESC NULLS LAST, id LIMIT ${q.points + 1}) p) AS points,
               COALESCE((SELECT bool_or(${OTHER_GROUP} = ANY(slice) OR segment = ${OTHER_GROUP}) FROM r), false) AS collides,
               ${q.keep ? sql`(SELECT COALESCE(array_agg(id::text ORDER BY id), '{}') FROM r)` : sql`NULL::text[]`} AS ids,
               ${q.burnUp ? burnUpOf(q.burnUp) : sql`'[]'::json`} AS series`,
    "insight aggregate",
  );
}

/** Each bucket's interval in Postgres, which steps a local timestamp by the calendar as `nextBucket` does. */
const intervals: Record<InsightBucket, string> = {
  day: "1 day",
  week: "7 days",
  month: "1 month",
  quarter: "3 months",
  year: "1 year",
};

/**
 * A burn-up of the rows `r` holds opened and closed (each the bucket it fell in, or null), as a
 * value over the statement's own `r`: every bucket from the first any row names to `last`, each
 * counted from the start by a running sum, the newest `max` of them, so a long history keeps its
 * recent end.
 */
export const burnUpOf = (b: BurnUp) =>
  sql`(WITH ev AS (SELECT opened AS b, 1 AS o, 0 AS c FROM r WHERE opened IS NOT NULL
                   UNION ALL SELECT closed, 0, 1 FROM r WHERE closed IS NOT NULL),
            per AS (SELECT b, sum(o)::int AS o, sum(c)::int AS c FROM ev GROUP BY b),
            span AS (SELECT generate_series(min(b)::timestamp, ${b.last}::timestamp, ${intervals[b.bucket]}::interval) AS t
                       FROM ev HAVING count(*) > 0),
            s AS (SELECT to_char(span.t, 'YYYY-MM-DD') AS key,
                         sum(COALESCE(per.o, 0)) OVER w AS opened, sum(COALESCE(per.c, 0)) OVER w AS closed
                    FROM span LEFT JOIN per ON per.b = to_char(span.t, 'YYYY-MM-DD')
                  WINDOW w AS (ORDER BY span.t))
       SELECT COALESCE(json_agg(json_build_object('key', n.key, 'opened', n.opened, 'closed', n.closed) ORDER BY n.key), '[]')
         FROM (SELECT * FROM s ORDER BY key DESC LIMIT ${b.max}) n)`;
