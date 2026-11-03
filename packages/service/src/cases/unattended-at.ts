import { type SQL, sql } from "drizzle-orm";

// The engine's stored verdict of no one able to act, read at an instant, apart from its writer so
// a read imports no notice (wave 7, CL-1).

/**
 * Whether no one could act on Case Requirement `cr` at `asOf`, else now: the stored verdict now; as
 * of an instant, the latest `case.requirement_unattended` event of it by then (wave 7, CL-1).
 */
export const unattendedAt = (asOf: Date | undefined, cr = sql.raw("cr")): SQL =>
  asOf === undefined
    ? sql`(${cr}.no_one_able_since IS NOT NULL)`
    : sql`COALESCE((SELECT (e.payload->>'unattended')::boolean FROM events e
          WHERE e.case_id = ${cr}.case_id AND e.type = 'case.requirement_unattended' AND e.subject_id = ${cr}.id
            AND e.occurred_at <= ${asOf}
          ORDER BY e.occurred_at DESC, e.sequence DESC LIMIT 1), false)`;

/** Why no one could act on `cr` at `asOf`, else now, as stored or as its latest event by then said. */
export const unattendedCauseAt = (asOf: Date | undefined, cr = sql.raw("cr")): SQL =>
  asOf === undefined
    ? sql`${cr}.no_one_able_cause`
    : sql`(SELECT e.payload->'cause' FROM events e
          WHERE e.case_id = ${cr}.case_id AND e.type = 'case.requirement_unattended' AND e.subject_id = ${cr}.id
            AND e.occurred_at <= ${asOf}
          ORDER BY e.occurred_at DESC, e.sequence DESC LIMIT 1)`;

/**
 * Whether no one could act on `cr` at `asOf`, else now, and why, for a read that selects both: as of
 * an instant, `join` reads the latest event once, as `ue`, and both columns read it; now, the
 * stored columns, with nothing to join.
 */
export const unattendedOf = (
  asOf: Date | undefined,
  cr = sql.raw("cr"),
): { join: SQL; unattended: SQL; cause: SQL } =>
  asOf === undefined
    ? {
        join: sql``,
        unattended: unattendedAt(undefined, cr),
        cause: unattendedCauseAt(undefined, cr),
      }
    : {
        join: sql`LEFT JOIN LATERAL (SELECT e.payload FROM events e
          WHERE e.case_id = ${cr}.case_id AND e.type = 'case.requirement_unattended' AND e.subject_id = ${cr}.id
            AND e.occurred_at <= ${asOf}
          ORDER BY e.occurred_at DESC, e.sequence DESC LIMIT 1) ue ON true`,
        unattended: sql`COALESCE((ue.payload->>'unattended')::boolean, false)`,
        cause: sql`(ue.payload->'cause')`,
      };
