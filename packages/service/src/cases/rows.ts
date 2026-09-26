import { Difference, Evaluation, finalStates, HistoryEntryPublic } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";

/** Row shapes on the wire (docs/client-architecture.md: per-table rows; every Case carries `version`). */
export const CaseRow = z.object({
  id: z.string(),
  project_id: z.string(),
  process_id: z.string(),
  process_version_id: z.string(),
  record_id: z.string(),
  intake_form_response_id: z.string().nullable(),
  number: z.number(),
  version: z.number(),
  final_state: z.enum(finalStates).nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  created_by_actor_id: z.string(),
});
export type CaseRow = z.infer<typeof CaseRow>;
/** The Case columns under a table alias; `version` is a bigint, cast so it arrives as a number. */
export const caseColumnsOf = (t: SQL) =>
  sql`${t}.id, ${t}.project_id, ${t}.process_id, ${t}.process_version_id, ${t}.record_id, ${t}.intake_form_response_id, ${t}.number, ${t}.version::int AS version, ${t}.final_state, ${t}.started_at, ${t}.ended_at, ${t}.created_at, ${t}.updated_at, ${t}.created_by_actor_id`;
export const caseColumns = caseColumnsOf(sql`cases`);

export const AssignmentRow = z.object({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string(),
  requirement_id: z.string(),
  assignee_actor_id: z.string().nullable(),
  due_at: z.string().nullable(),
  status: z.enum(["open", "completed", "no_longer_needed", "cancelled"]),
  completed_by_history_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export const assignmentColumns = sql`a.id, a.case_id, a.case_requirement_id, cr.requirement_id, a.assignee_actor_id, a.due_at, a.status, a.completed_by_history_id, a.created_at, a.updated_at`;

export const DecisionRow = z.object({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string(),
  requirement_id: z.string(),
  history_id: z.string(),
  requirement_name_snapshot: z.string(),
  outcome: z.string(),
  effect: z.string(),
  actor_id: z.string(),
  actor_display_name_snapshot: z.string(),
  authority: z.string(),
  on_behalf_of_actor_id: z.string().nullable(),
  channel: z.string(),
  rationale: z.string().nullable(),
  evidence_ids: z.array(z.string()),
  policy_version_ids: z.array(z.string()),
  due_at_snapshot: z.string().nullable(),
  superseded_by_history_id: z.string().nullable(),
  reconfirms_decision_id: z.string().nullable(),
  occurred_at: z.string(),
});
export const decisionColumns = sql`d.id, d.case_id, d.case_requirement_id, cr.requirement_id, d.history_id, d.requirement_name_snapshot, d.outcome, d.effect, d.actor_id, d.actor_display_name_snapshot, d.authority, d.on_behalf_of_actor_id, d.channel, d.rationale, d.evidence_ids, d.policy_version_ids, d.due_at_snapshot, d.superseded_by_history_id, d.reconfirms_decision_id, d.occurred_at`;

export const EvidenceRow = z.object({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string().nullable(),
  requirement_id: z.string().nullable(),
  kind: z.enum(["document", "form_response"]),
  document_version_id: z.string().nullable(),
  form_response_id: z.string().nullable(),
  role: z.string().nullable(),
  supersedes_evidence_id: z.string().nullable(),
  channel: z.string(),
  history_id: z.string(),
  created_at: z.string(),
  created_by_actor_id: z.string(),
});
/** Evidence `e` is current: no later Evidence item supersedes it. */
export const currentEvidence = sql`NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)`;

export const evidenceColumns = sql`e.id, e.case_id, e.case_requirement_id, cr.requirement_id, e.kind, e.document_version_id, e.form_response_id, e.role, e.supersedes_evidence_id, e.channel, e.history_id, e.created_at, e.created_by_actor_id`;

export const historyColumns = sql`h.id, h.case_id, h.sequence::int AS sequence, h.command, h.process_version_id, cr.requirement_id, h.decision_id, h.attribute_value_id, h.actor_id, h.authority, h.on_behalf_of_actor_id, h.channel, h.reason, h.enforcement, h.requirement_statuses_before, h.requirement_statuses_after, h.milestones_before, h.milestones_after, h.evidence_ids, h.policy_version_ids, h.xid, h.occurred_at, h.detail`;

export { Evaluation, HistoryEntryPublic };

/** What every command answers with (docs/api-surface.md, `decide`): the canonical Case, the history id, the transaction id. */
export const CommandResult = z.object({
  case: CaseRow,
  evaluation: Evaluation,
  history_id: z.string().nullable(),
  xid: z.string().nullable(),
  difference: Difference,
});

/** A `dry_run`: the difference and the confirmation text; nothing written. */
export const PreviewResult = z.object({
  dry_run: z.literal(true),
  before: Evaluation,
  after: Evaluation,
  difference: Difference,
  confirmation: z.string(),
});

export const CommandOutput = z.union([PreviewResult, CommandResult]);
