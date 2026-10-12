import type { Change } from "@ofrecord/engine";
import type { CaseRow, DecisionRow, StoredReturnAsk } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { rows, type Tx } from "../session/index.ts";
import type { AssignmentBase } from "./detail.ts";
import {
  assignmentColumns,
  assignmentOpenedAt,
  assignmentUpdatedAt,
  decisionColumns,
} from "./rows.ts";

/**
 * Reads of a Case as of an instant (docs/api-surface.md, `as_of`; docs/audit-package.md,
 * Determinism): nothing recorded after the instant shows, and nothing that changed after it shows
 * its later state. History and Decisions are cut at the last entry at or before the instant; a
 * Case row, an Assignment, and a Decision's supersession are read back to what they were then.
 */
interface CaseAtEntry {
  /** The sequence of the last entry at or before the instant; 0 before the Case started. */
  lastSequence: number;
  lastAt: Date | null;
  /** The Process version of that entry, the one in force at the instant. */
  processVersionId: string | null;
  /** The Case's end, when an entry at or before the instant ended it. */
  ended: Extract<Change, { kind: "ended" }> | undefined;
}

/** The Case row as it stood after the last entry at or before the instant. */
export function caseRowAsOf<
  R extends Pick<CaseRow, "version" | "process_version_id"> & {
    final_state: CaseRow["final_state"];
    ended_at: Date | string | null;
    updated_at: Date | string;
  },
>(row: R, at: CaseAtEntry): R {
  return {
    ...row,
    version: at.lastSequence,
    process_version_id: at.processVersionId ?? row.process_version_id,
    final_state: at.ended?.state ?? null,
    ended_at: at.ended?.at ?? null,
    updated_at: at.lastAt ?? row.updated_at,
  };
}

/**
 * The Assignments of a Case as they stood at the instant: those opened by then
 * (`assignmentOpenedAt`), with a later close read back to open. `onlyOpen` keeps the ones open at
 * the instant, as `get-case` shows them. An Assignment closed at its `closed_at`, the clock's
 * instant its closer recorded (a command's entry, or a repair's own); a row closed before that
 * column existed falls back to its closing entry's instant.
 */
export function assignmentsAsOf(
  tx: Tx,
  caseId: string,
  asOf: Date,
  options: { onlyOpen: boolean },
) {
  const closedLater = sql`(a.status <> 'open' AND COALESCE(a.closed_at, ch.occurred_at, a.updated_at) > ${asOf})`;
  return rows<AssignmentBase>(
    tx,
    sql`SELECT a.id, a.case_id, a.case_requirement_id, cr.requirement_id, a.assignee_actor_id, a.assignee_role, a.due_at,
               CASE WHEN ${closedLater} THEN 'open' ELSE a.status END AS status,
               CASE WHEN ${closedLater} THEN NULL ELSE a.completed_by_history_id END AS completed_by_history_id,
               a.created_at, ${assignmentUpdatedAt(sql`(a.status = 'open' OR ${closedLater})`)},
               (SELECT count(*)::int FROM events e
                 WHERE e.case_id = a.case_id AND e.type = 'assignment.reminded' AND e.subject_id = a.id
                   AND e.occurred_at <= ${asOf}) AS reminders_sent,
               a.reminders_max
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          LEFT JOIN case_history ch ON ch.id = a.completed_by_history_id
         WHERE a.case_id = ${caseId} AND ${assignmentOpenedAt} <= ${asOf}
           ${options.onlyOpen ? sql`AND (a.status = 'open' OR ${closedLater})` : sql``}
         ORDER BY a.created_at, a.id`,
  );
}

/** Every open Assignment now, as `get-case` shows them without `as_of` and in the same order. */
export const openAssignments = (tx: Tx, caseId: string) =>
  rows<AssignmentBase>(
    tx,
    sql`SELECT ${assignmentColumns} FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND a.status = 'open' ORDER BY a.created_at, a.id`,
  );

/** A Decision as its table holds it, before its sentence and the Policy versions a read adds. */
type StoredDecision = Omit<z.input<typeof DecisionRow>, "policy_versions" | "sentence">;

/**
 * The Decisions recorded by the entry `lastSequence` or earlier, each with its sequence and, when a
 * command by then superseded it, the superseding entry's sequence; a later supersession is cleared.
 * Each carries its runs and asks (A), which the Audit package prints and `get-case` leaves out.
 */
export async function decisionsAsOf(tx: Tx, caseId: string, lastSequence: number) {
  const found = await rows<
    StoredDecision & {
      sequence: number;
      superseded_by_sequence: number | null;
      check_run_ids: string[];
      asks: StoredReturnAsk[];
    }
  >(
    tx,
    sql`SELECT ${decisionColumns}, d.check_run_ids, d.asks, h.sequence::int AS sequence,
               CASE WHEN s.sequence <= ${lastSequence} THEN s.sequence::int END AS superseded_by_sequence
          FROM decisions d
          JOIN case_requirements cr ON cr.id = d.case_requirement_id
          JOIN case_history h ON h.id = d.history_id
          LEFT JOIN case_history s ON s.id = d.superseded_by_history_id
         WHERE d.case_id = ${caseId} AND h.sequence <= ${lastSequence}
         ORDER BY h.sequence, d.id`,
  );
  // A supersession made after `lastSequence` is cleared.
  return found.map((d) =>
    d.superseded_by_sequence === null ? { ...d, superseded_by_history_id: null } : d,
  );
}

/** Every Decision now, as `get-case` shows them without `as_of` and in the same order. */
export const allDecisions = (tx: Tx, caseId: string) =>
  rows<StoredDecision>(
    tx,
    sql`SELECT ${decisionColumns} FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
          JOIN case_history h ON h.id = d.history_id
         WHERE d.case_id = ${caseId} ORDER BY h.sequence, d.id`,
  );
