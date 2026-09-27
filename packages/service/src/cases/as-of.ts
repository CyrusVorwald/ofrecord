import type { Change } from "@ofrecord/engine";
import type { CaseRow, DecisionRow } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { rows, type Tx } from "../session/index.ts";
import type { AssignmentBase } from "./detail.ts";
import { assignmentColumns, assignmentUpdatedAt, decisionColumns } from "./rows.ts";

/**
 * Reads of a Case as of an instant (docs/api-surface.md, `as_of`; docs/audit-package.md,
 * Determinism): nothing recorded after the instant shows, and nothing that changed after it shows
 * its later state. History and Decisions are cut at the last entry at or before the instant; a
 * Case row, an Assignment, and a Decision's supersession are read back to what they were then.
 */
export interface CaseAtEntry {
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
 * The Assignments of a Case as they stood at the instant: those created by then, with a later close
 * read back to open. `onlyOpen` keeps the ones open at the instant, as `get-case` shows them.
 * An Assignment is created in the transaction of a history entry, so it opened at that entry's
 * `occurred_at`: the entry whose `created_at`, the transaction's start, equals its own. One a
 * repair of the projections created has no entry and counts from its own `created_at`. It closed
 * at its `closed_at`, the clock's instant its closer recorded (a command's entry, or a repair's
 * own); a row closed before that column existed falls back to its closing entry's instant.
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
               a.created_at, ${assignmentUpdatedAt(sql`(a.status = 'open' OR ${closedLater})`)}
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          LEFT JOIN case_history ch ON ch.id = a.completed_by_history_id
          LEFT JOIN LATERAL (
            SELECT h.occurred_at FROM case_history h
             WHERE h.case_id = a.case_id AND h.created_at = a.created_at
             ORDER BY h.sequence LIMIT 1
          ) opened ON true
         WHERE a.case_id = ${caseId} AND COALESCE(opened.occurred_at, a.created_at) <= ${asOf}
           ${options.onlyOpen ? sql`AND (a.status = 'open' OR ${closedLater})` : sql``}
         ORDER BY a.created_at, a.id`,
  );
}

/** Every open Assignment now, as `get-case` shows them without `as_of`. */
export const openAssignments = (tx: Tx, caseId: string) =>
  rows<AssignmentBase>(
    tx,
    sql`SELECT ${assignmentColumns} FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND a.status = 'open' ORDER BY a.id`,
  );

/** A Decision as its table holds it, before the Policy versions a read names beside their ids. */
type StoredDecision = Omit<z.input<typeof DecisionRow>, "policy_versions">;

/**
 * The Decisions recorded by the entry `lastSequence` or earlier, each with its sequence and, when a
 * command by then superseded it, the superseding entry's sequence; a later supersession is cleared.
 */
export function decisionsAsOf(tx: Tx, caseId: string, lastSequence: number) {
  return rows<StoredDecision & { sequence: number; superseded_by_sequence: number | null }>(
    tx,
    sql`SELECT d.id, d.case_id, d.case_requirement_id, cr.requirement_id, d.history_id, d.requirement_name_snapshot, d.outcome, d.effect,
               d.actor_id, d.actor_display_name_snapshot, d.authority, d.on_behalf_of_actor_id, d.channel, d.rationale, d.evidence_ids,
               d.policy_version_ids, d.due_at_snapshot,
               CASE WHEN s.sequence <= ${lastSequence} THEN d.superseded_by_history_id END AS superseded_by_history_id,
               d.reconfirms_decision_id, d.occurred_at,
               h.sequence::int AS sequence,
               CASE WHEN s.sequence <= ${lastSequence} THEN s.sequence::int END AS superseded_by_sequence
          FROM decisions d
          JOIN case_requirements cr ON cr.id = d.case_requirement_id
          JOIN case_history h ON h.id = d.history_id
          LEFT JOIN case_history s ON s.id = d.superseded_by_history_id
         WHERE d.case_id = ${caseId} AND h.sequence <= ${lastSequence}
         ORDER BY h.sequence, d.id`,
  );
}

/** Every Decision now, as `get-case` shows them without `as_of`. */
export const allDecisions = (tx: Tx, caseId: string) =>
  rows<StoredDecision>(
    tx,
    sql`SELECT ${decisionColumns} FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
         WHERE d.case_id = ${caseId} ORDER BY d.id`,
  );
