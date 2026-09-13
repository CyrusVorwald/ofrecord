import { Evaluation, HistoryEntryPublic } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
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
  final_state: z.enum(["approved", "closed", "rejected"]).nullable(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  created_by_actor_id: z.string(),
});
export type CaseRow = z.infer<typeof CaseRow>;
/** `version` is a bigint; cast so it arrives as a number. */
export const caseColumns = sql`id, project_id, process_id, process_version_id, record_id, intake_form_response_id, number, version::int AS version, final_state, started_at, ended_at, created_at, updated_at, created_by_actor_id`;

export const CaseRequirementRow = z.object({
  id: z.string(),
  case_id: z.string(),
  requirement_id: z.string(),
  kind: z.string(),
  enforcement: z.string(),
  status: z.string(),
  origin: z.string(),
  spec: z.record(z.string(), z.unknown()).nullable(),
  opened_at: z.string().nullable(),
  due_at: z.string().nullable(),
  created_by_history_id: z.string(),
  closed_by_history_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export const caseRequirementColumns = sql`id, case_id, requirement_id, kind, enforcement, status, origin, spec, opened_at, due_at, created_by_history_id, closed_by_history_id, created_at, updated_at`;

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
export const evidenceColumns = sql`e.id, e.case_id, e.case_requirement_id, cr.requirement_id, e.kind, e.document_version_id, e.form_response_id, e.role, e.supersedes_evidence_id, e.channel, e.history_id, e.created_at, e.created_by_actor_id`;

export const historyColumns = sql`h.id, h.case_id, h.sequence::int AS sequence, h.command, h.process_version_id, cr.requirement_id, h.decision_id, h.attribute_value_id, h.actor_id, h.authority, h.on_behalf_of_actor_id, h.channel, h.reason, h.enforcement, h.requirement_statuses_before, h.requirement_statuses_after, h.milestones_before, h.milestones_after, h.evidence_ids, h.policy_version_ids, h.xid, h.occurred_at, h.detail`;

export { Evaluation, HistoryEntryPublic };

/** What every command answers with (docs/api-surface.md, `decide`): the canonical Case, the history id, the transaction id. */
export const CommandResult = z.object({
  case: CaseRow,
  evaluation: Evaluation,
  history_id: z.string().nullable(),
  xid: z.string().nullable(),
  difference: z.object({
    introduced: z.array(z.string()),
    withdrawn: z.array(z.string()),
    needsReconfirmation: z.array(z.string()),
    remainsValid: z.array(z.string()),
    reopened: z.array(z.string()),
    milestonesReached: z.array(z.string()),
    milestonesLost: z.array(z.string()),
    ended: z.enum(["approved", "closed", "rejected"]).optional(),
    sentences: z.array(z.string()),
  }),
});

/** A `dry_run`: the difference and the confirmation text; nothing written. */
export const PreviewResult = z.object({
  dry_run: z.literal(true),
  before: Evaluation,
  after: Evaluation,
  difference: CommandResult.shape.difference,
  confirmation: z.string(),
});

export const CommandOutput = z.union([PreviewResult, CommandResult]);
