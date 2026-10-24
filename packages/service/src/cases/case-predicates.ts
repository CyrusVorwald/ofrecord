import { type SQL, sql } from "drizzle-orm";

/**
 * Whether Case `c` has a delivery failure not yet sorted out (docs/api-surface.md, Notices): it has
 * not ended, and the acknowledgement raised for a failure is still open, or for one with none
 * raised, the Assignment whose notice failed is.
 */
export const caseDeliveryFailed = sql`(c.final_state IS NULL AND EXISTS (SELECT 1 FROM delivery_failures df WHERE df.case_id = c.id AND CASE WHEN df.raised_requirement_id IS NULL THEN EXISTS (SELECT 1 FROM assignments a WHERE a.id = df.assignment_id AND a.status = 'open') ELSE EXISTS (SELECT 1 FROM case_requirements r WHERE r.case_id = c.id AND r.requirement_id = df.raised_requirement_id AND r.status = 'open') END))`;

/**
 * Whether case Requirement `r` is still to be worked now, as the evaluation reads one: open (blocked
 * is stored as open) or awaiting reconfirmation (stored as satisfied, with the flag beside it). The
 * overdue flag, the timeliness group, the due and waiting orders and the open Requirement filter all
 * keep the same Requirements (`requirementOpenAt` reads it as of an instant).
 */
export const requirementToWork = (r: SQL = sql`r`): SQL =>
  sql`(${r}.status = 'open' OR ${r}.awaiting_reconfirmation)`;

/**
 * Whether Case `c` is overdue: it has not ended and a Requirement still to be worked is past its
 * deadline, its deadline not paused by a Return it made. One fragment for the row's summary, the
 * inbox and the `overdue` filter.
 */
export const caseOverdue = (now: Date): SQL =>
  sql`(c.final_state IS NULL AND EXISTS (SELECT 1 FROM case_requirements r WHERE r.case_id = c.id AND ${requirementToWork()} AND r.paused_at IS NULL AND r.due_at < ${now}))`;
