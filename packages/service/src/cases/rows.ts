/**
 * The SQL that reads the Case rows in their wire shapes. The shapes themselves are the contract's
 * (packages/schemas, contracts/cases.ts); every Case carries `version`.
 */
import { type SQL, sql } from "drizzle-orm";
import { starterOf } from "./starter.ts";

/** The Case columns under a table alias; `version` is a bigint, cast so it arrives as a number. */
export const caseColumnsOf = (t: SQL) =>
  sql`${t}.id, ${t}.project_id, ${t}.process_id, ${t}.process_version_id, ${t}.record_id, ${t}.intake_form_response_id, ${t}.number, ${t}.version::int AS version, ${t}.final_state, ${t}.started_at, ${t}.ended_at, ${t}.created_at, ${t}.updated_at, ${t}.created_by_actor_id, ${t}.requested_for_actor_id, ${starterOf(t)} AS started_by_actor_id,
    CASE WHEN ${t}.external_source IS NULL THEN NULL ELSE jsonb_build_object('source', ${t}.external_source, 'id', ${t}.external_id, 'url', ${t}.external_url, 'app', ${t}.external_app) END AS external_ref`;
export const caseColumns = caseColumnsOf(sql`cases`);

/**
 * An open Assignment answers its `created_at` as its `updated_at`: what changes on an open row (the
 * Actors a pool does not ask, the Role a repair restores) is bookkeeping, and the one change a
 * reader sees is its close. So a read now and a read as of an instant print the same row.
 */
export const assignmentUpdatedAt = (open: SQL) =>
  sql`CASE WHEN ${open} THEN a.created_at ELSE a.updated_at END AS updated_at`;

/**
 * When Assignment `a` opened: its own `created_at`, the instant its operation took from the clock,
 * a command's and a repair's alike, the same instant its history entry's `occurred_at` holds
 * (eow-b, 29 October). Before, a command's row took the transaction's start, so this found the
 * entry of that transaction to read its instant.
 */
export const assignmentOpenedAt = sql`a.created_at`;

/**
 * Assignment `a` closed after `instant`: every close writes `closed_at`, the clock's instant its
 * closer recorded (a command's entry, or a repair's own), so an open row has none.
 */
export const assignmentClosedAfter = (instant: SQL | Date) =>
  sql`(a.status <> 'open' AND a.closed_at > ${instant})`;

/** Assignment `a` was open at `instant`: opened by then, and still open or closed after it. */
export const assignmentOpenAt = (instant: SQL | Date) =>
  sql`(${assignmentOpenedAt} <= ${instant} AND (a.status = 'open' OR ${assignmentClosedAfter(instant)}))`;

/**
 * An open Assignment as a live read shows it: its deadline is its Requirement's, which may have moved
 * since the row opened; `assignments.due_at` keeps the deadline as asked then.
 */
export const assignmentColumns = sql`a.id, a.case_id, a.case_requirement_id, cr.requirement_id, a.assignee_actor_id, a.assignee_role, cr.due_at, a.status, a.completed_by_history_id, a.created_at, ${assignmentUpdatedAt(sql`a.status = 'open'`)}, a.reminders_sent, a.reminders_max`;

export const decisionColumns = sql`d.id, d.case_id, d.case_requirement_id, cr.requirement_id, d.history_id, d.requirement_name_snapshot, d.outcome, d.effect, d.actor_id, d.actor_display_name_snapshot, d.authority, d.on_behalf_of_actor_id, d.channel, d.rationale, d.evidence_ids, d.policy_version_ids, d.due_at_snapshot, d.superseded_by_history_id, d.reconfirms_decision_id, d.occurred_at, d.identification_method, d.identity_provider, d.sign_in_methods, d.sign_in_context_class, d.signed_in_at, d.sign_in_factors, d.reauthenticated_at, d.signature_meaning`;

/** Evidence `e` is current: no later Evidence item supersedes it. */
export const currentEvidence = sql`NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)`;

export const evidenceColumns = sql`e.id, e.case_id, e.case_requirement_id, cr.requirement_id, e.kind, e.document_version_id, e.form_response_id, e.role, e.supersedes_evidence_id, e.channel, e.history_id, e.created_at, e.created_by_actor_id`;

/**
 * History entry `h` is in the prefix a read as of `asOf` takes: the entries up to the last one
 * recorded by then (docs/api-surface.md, `as_of`); every entry without one. `caseId` is the Case's
 * id, or `h.case_id` to cut each Case of a read of several by its own.
 */
export const historyCutAt = (caseId: string | SQL, asOf: Date | null) =>
  sql`(${asOf}::timestamptz IS NULL OR h.sequence <= (
        SELECT COALESCE(max(l.sequence), 0) FROM case_history l WHERE l.case_id = ${caseId} AND l.occurred_at <= ${asOf}::timestamptz))`;

export const historyColumns = sql`h.id, h.case_id, h.sequence::int AS sequence, h.command, h.process_version_id, cr.requirement_id, (SELECT d.id FROM decisions d WHERE d.history_id = h.id) AS decision_id, h.attribute_value_id, h.actor_id, h.authority, h.on_behalf_of_actor_id, h.channel, h.reason, h.enforcement, h.requirement_statuses_before, h.requirement_statuses_after, h.milestones_before, h.milestones_after, h.evidence_ids, h.policy_version_ids, h.xid, h.occurred_at, (SELECT jsonb_build_object('method', d.identification_method, 'provider', d.identity_provider) FROM decisions d WHERE d.history_id = h.id) AS identification, h.detail, h.check_run_ids, h.check_overrides`;
