import { uuidv7 } from "@ofrecord/db/ids";
import {
  type AssignmentChanges,
  type Assignment as DesiredAssignment,
  type Result,
  type Started,
  storedStatus,
} from "@ofrecord/engine";
import type { Evaluation, Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { emitEvents, type OutboundEvent } from "../events.ts";
import { enqueue } from "../jobs/queue.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import type { LoadedCase } from "./load-state.ts";

/**
 * Persists what the engine decided, in the order the keys allow (docs/data-model.md, History and
 * Decisions): the history row first, then the Requirement rows it names, then the Decision,
 * Evidence, supersessions, the Case's end, the Assignments, and the events.
 */
export interface PersistInput {
  ctx: OperationContext;
  loaded: LoadedCase;
  result: Result | Started;
  sequence: number;
  /** The rows minted before the engine ran: the history id and, for `set-fact`, the value id. */
  historyId: string;
  attributeValueId?: string;
  processVersionId: string;
  /** `case_history.command`: the registry name with underscores. */
  command: string;
  after: Evaluation;
  before: Evaluation;
  idempotencyKey?: string;
}

const isResult = (r: Result | Started): r is Result => "entry" in r && "changed" in r;

export async function persistResult(input: PersistInput): Promise<{ eventIds: string[] }> {
  const { ctx, loaded, result, after, before } = input;
  const tx = ctx.tx;
  const org = ctx.session.organizationId;
  const caseId = loaded.row.id;
  const projectId = loaded.projectId;
  const entry = result.entry;
  const requirementRowIds = loaded.requirementRowIds;
  // Requirement rows that do not exist yet get their ids now: the history row may name one.
  for (const r of after.requirements) {
    if (!requirementRowIds.has(r.id)) requirementRowIds.set(r.id, uuidv7());
  }
  const rowIdOf = (requirementId: string | undefined) =>
    requirementId ? (requirementRowIds.get(requirementId) ?? null) : null;

  await tx.execute(
    sql`INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, case_requirement_id, decision_id, attribute_value_id,
          actor_id, authority, on_behalf_of_actor_id, channel, reason, enforcement, requirement_statuses_before, requirement_statuses_after,
          milestones_before, milestones_after, evidence_ids, policy_version_ids, occurred_at, idempotency_key, detail, created_by_actor_id)
        VALUES (${input.historyId}, ${org}, ${projectId}, ${caseId}, ${input.processVersionId}, ${input.sequence}, ${input.command},
          ${rowIdOf(entry.requirementId)}, ${entry.decisionId ?? null}, ${input.attributeValueId ?? null},
          ${ctx.actor.id}, ${entry.authority}, NULL, ${ctx.channel}, ${entry.reason ?? null}, ${entry.enforcement ?? null},
          ${jsonb(entry.requirementStatusesBefore)}, ${jsonb(entry.requirementStatusesAfter)},
          ${textArrayOf(entry.milestonesBefore)}, ${textArrayOf(entry.milestonesAfter)}, ${uuidArray(entry.evidenceIds)}, ${uuidArray(entry.policyVersionIds)},
          ${ctx.now}, ${input.idempotencyKey ?? null}, ${jsonb(entry.detail)}, ${ctx.actor.id})`,
  );

  // Case Requirements: one row per Requirement the evaluation knows, with the stored status.
  const existing = new Map(
    (
      await rows<{ id: string; status: string; closed_by_history_id: string | null }>(
        tx,
        sql`SELECT id, status, closed_by_history_id FROM case_requirements WHERE case_id = ${caseId}`,
      )
    ).map((r) => [r.id, r]),
  );
  const addedSpecs = new Map<string, Requirement>();
  for (const c of result.state.changes) {
    if (c.kind === "added" && c.spec) addedSpecs.set(c.requirementId, c.spec);
    if (c.kind === "removed" && c.spec) addedSpecs.set(c.requirementId, c.spec);
  }
  const openStatuses = new Set(["open", "not_applicable"]);
  for (const r of after.requirements) {
    const id = requirementRowIds.get(r.id) as string;
    const status = storedStatus(r.status);
    const openedAt = result.state.openedAt[r.id] ?? null;
    const dueAt = r.dueAt ? new Date(r.dueAt) : null;
    const spec = r.origin === "added" ? (addedSpecs.get(r.id) ?? null) : null;
    const current = existing.get(id);
    if (!current) {
      await tx.execute(
        sql`INSERT INTO case_requirements (id, organization_id, project_id, case_id, requirement_id, kind, enforcement, status, origin, spec, opened_at, due_at, created_by_history_id, closed_by_history_id, created_by_actor_id)
            VALUES (${id}, ${org}, ${projectId}, ${caseId}, ${r.id}, ${r.kind}, ${r.enforcement}, ${status}, ${r.origin}, ${spec ? jsonb(spec) : null}, ${openedAt}, ${dueAt}, ${input.historyId},
                    ${openStatuses.has(status) ? null : input.historyId}, ${ctx.actor.id})`,
      );
      continue;
    }
    const closedBy = openStatuses.has(status)
      ? null
      : openStatuses.has(current.status) || current.closed_by_history_id === null
        ? input.historyId
        : current.closed_by_history_id;
    await tx.execute(
      sql`UPDATE case_requirements SET status = ${status}, enforcement = ${r.enforcement}, kind = ${r.kind}, origin = ${r.origin},
            spec = COALESCE(${spec ? jsonb(spec) : null}, spec), opened_at = ${openedAt}, due_at = ${dueAt}, closed_by_history_id = ${closedBy}
           WHERE id = ${id}`,
    );
  }

  if (isResult(result) && result.decision) {
    const d = result.decision;
    const requirement =
      before.requirements.find((r) => r.id === d.requirementId) ??
      after.requirements.find((r) => r.id === d.requirementId);
    await tx.execute(
      sql`INSERT INTO decisions (id, organization_id, project_id, case_id, case_requirement_id, history_id, requirement_name_snapshot, outcome, effect,
            actor_id, actor_display_name_snapshot, authority, on_behalf_of_actor_id, channel, rationale, evidence_ids, policy_version_ids, due_at_snapshot,
            reconfirms_decision_id, occurred_at, created_by_actor_id)
          VALUES (${d.id}, ${org}, ${projectId}, ${caseId}, ${rowIdOf(d.requirementId)}, ${input.historyId}, ${requirement?.name ?? d.requirementId}, ${d.outcome}, ${d.effect},
            ${d.actorId}, ${result.state.names.actors[d.actorId] ?? ctx.actor.displayName}, ${d.authority}, ${d.deciderId === d.actorId ? null : d.deciderId}, ${ctx.channel},
            ${d.rationale ?? null}, ${uuidArray(d.evidenceIds)}, ${uuidArray(d.policyVersionIds)}, ${d.dueAt ?? null}, ${d.reconfirmsDecisionId ?? null}, ${ctx.now}, ${ctx.actor.id})`,
    );
  }
  const evidenceItem = isResult(result) ? result.evidence : result.evidence;
  if (evidenceItem && (!isResult(result) || result.entry.evidenceId === evidenceItem.id)) {
    await tx.execute(
      sql`INSERT INTO evidence (id, organization_id, project_id, case_id, case_requirement_id, kind, document_version_id, form_response_id, role, supersedes_evidence_id, channel, history_id, created_by_actor_id)
          VALUES (${evidenceItem.id}, ${org}, ${projectId}, ${caseId}, ${rowIdOf(evidenceItem.requirementId)}, ${evidenceItem.kind}, ${evidenceItem.documentVersionId ?? null}, ${evidenceItem.formResponseId ?? null},
                  ${evidenceItem.role ?? null}, ${isResult(result) ? (result.supersedesEvidenceId ?? null) : null}, ${ctx.channel}, ${input.historyId}, ${ctx.actor.id})`,
    );
  }
  if (isResult(result) && result.supersededDecisionIds.length) {
    await tx.execute(
      sql`UPDATE decisions SET superseded_by_history_id = ${input.historyId}
           WHERE id = ANY(${uuidArray(result.supersededDecisionIds)}) AND superseded_by_history_id IS NULL`,
    );
  }
  if (input.processVersionId !== loaded.row.process_version_id) {
    await tx.execute(
      sql`UPDATE cases SET process_version_id = ${input.processVersionId} WHERE id = ${caseId}`,
    );
  }
  if (result.ended) {
    await tx.execute(
      sql`UPDATE cases SET final_state = ${result.ended.state}, ended_at = ${ctx.now} WHERE id = ${caseId} AND final_state IS NULL`,
    );
  }

  const assignmentIds = await applyAssignments(tx, {
    org,
    projectId,
    caseId,
    historyId: input.historyId,
    by: ctx.actor.id,
    changes: result.assignmentChanges,
    desired: result.assignments,
    rowIdOf,
  });
  // Deadlines are durable jobs that re-check at fire time (docs/case-model.md, Execution core).
  for (const a of result.assignmentChanges.created) {
    if (!a.dueAt) continue;
    const requirementRowId = rowIdOf(a.requirementId) as string;
    await enqueue(
      tx,
      { organizationId: org, by: ctx.actor.id, now: ctx.now },
      {
        kind: "deadline",
        payload: {
          case_id: caseId,
          case_requirement_id: requirementRowId,
          due_at: a.dueAt.toISOString(),
        },
        runAt: a.dueAt,
        key: `deadline:${requirementRowId}:${a.dueAt.toISOString()}`,
      },
    );
  }

  const xid = await currentXid(tx, input.historyId);
  const events: OutboundEvent[] = [
    {
      type: "case.command_applied",
      subjectId: caseId,
      caseId,
      payload: {
        id: input.historyId,
        case_id: caseId,
        sequence: input.sequence,
        command: input.command,
        process_version_id: input.processVersionId,
        requirement_id: entry.requirementId ?? null,
        decision_id: entry.decisionId ?? null,
        attribute_value_id: input.attributeValueId ?? null,
        actor_id: ctx.actor.id,
        authority: entry.authority,
        on_behalf_of_actor_id: null,
        channel: ctx.channel,
        reason: entry.reason ?? null,
        enforcement: entry.enforcement ?? null,
        requirement_statuses_before: entry.requirementStatusesBefore,
        requirement_statuses_after: entry.requirementStatusesAfter,
        milestones_before: entry.milestonesBefore,
        milestones_after: entry.milestonesAfter,
        evidence_ids: entry.evidenceIds,
        policy_version_ids: entry.policyVersionIds,
        xid: xid ?? "",
        occurred_at: ctx.now.toISOString(),
        detail: entry.detail,
      },
    },
  ];
  if (evidenceItem && (!isResult(result) || result.entry.evidenceId === evidenceItem.id)) {
    events.push({
      type: "evidence.added",
      subjectId: evidenceItem.id,
      caseId,
      payload: {
        evidence_id: evidenceItem.id,
        case_id: caseId,
        requirement_id: evidenceItem.requirementId ?? null,
        kind: evidenceItem.kind,
      },
    });
  }
  for (const e of result.events) {
    events.push({
      type: e.type,
      subjectId: subjectOf(e.type, e.payload, caseId, rowIdOf, assignmentIds),
      caseId,
      payload: e.payload,
    });
  }
  const eventIds = await emitEvents(
    tx,
    { organizationId: org, actorId: ctx.actor.id, now: ctx.now },
    events,
  );
  return { eventIds };
}

const textArrayOf = (values: string[]) =>
  values.length === 0
    ? sql`'{}'::text[]`
    : sql`ARRAY[${sql.join(
        values.map((v) => sql`${v}`),
        sql`, `,
      )}]::text[]`;

const assignmentKey = (requirementId: string, assignee: string | null) =>
  `${requirementId}:${assignee ?? "*"}`;

async function applyAssignments(
  tx: Tx,
  input: {
    org: string;
    projectId: string;
    caseId: string;
    historyId: string;
    by: string;
    changes: AssignmentChanges;
    desired: DesiredAssignment[];
    rowIdOf: (requirementId: string | undefined) => string | null;
  },
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  // A reassignment names the Requirement only: its open rows are reconciled with the desired set.
  for (const requirementId of input.changes.reassigned) {
    const rowId = input.rowIdOf(requirementId);
    const wanted = input.desired.filter((a) => a.requirementId === requirementId);
    const open = await rows<{ id: string; assignee_actor_id: string | null }>(
      tx,
      sql`SELECT id, assignee_actor_id FROM assignments WHERE case_requirement_id = ${rowId} AND status = 'open'`,
    );
    for (const row of open) {
      if (wanted.some((w) => w.assigneeActorId === row.assignee_actor_id)) continue;
      await tx.execute(
        sql`UPDATE assignments SET status = 'cancelled', completed_by_history_id = ${input.historyId} WHERE id = ${row.id}`,
      );
    }
    for (const w of wanted) {
      if (open.some((row) => row.assignee_actor_id === w.assigneeActorId)) continue;
      const id = uuidv7();
      await tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, due_at, status, created_by_actor_id)
            VALUES (${id}, ${input.org}, ${input.projectId}, ${input.caseId}, ${rowId}, ${w.assigneeActorId}, ${w.dueAt ?? null}, 'open', ${input.by})`,
      );
    }
    if (rowId) ids.set(assignmentKey(requirementId, null), rowId);
  }
  for (const a of input.changes.closed) {
    const closed = await rows<{ id: string }>(
      tx,
      sql`UPDATE assignments SET status = ${a.reason}, completed_by_history_id = ${input.historyId}
           WHERE case_id = ${input.caseId} AND case_requirement_id = ${input.rowIdOf(a.requirementId)} AND status = 'open'
             AND assignee_actor_id IS NOT DISTINCT FROM ${a.assigneeActorId} RETURNING id`,
    );
    for (const r of closed) ids.set(assignmentKey(a.requirementId, a.assigneeActorId), r.id);
  }
  for (const a of input.changes.created) {
    const id = uuidv7();
    await tx.execute(
      sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, due_at, status, created_by_actor_id)
          VALUES (${id}, ${input.org}, ${input.projectId}, ${input.caseId}, ${input.rowIdOf(a.requirementId)}, ${a.assigneeActorId}, ${a.dueAt ?? null}, 'open', ${input.by})`,
    );
    ids.set(assignmentKey(a.requirementId, a.assigneeActorId), id);
  }
  return ids;
}

/** `events.subject_id` from the ids the engine's payloads name (docs/api-surface.md, Operations). */
function subjectOf(
  type: string,
  payload: Record<string, unknown>,
  caseId: string,
  rowIdOf: (requirementId: string | undefined) => string | null,
  assignmentIds: Map<string, string>,
): string {
  const requirementId = payload.requirement_id as string | undefined;
  if (type === "case.requirement_changed") return rowIdOf(requirementId) ?? caseId;
  if (type === "assignment.created" || type === "assignment.closed") {
    return (
      assignmentIds.get(
        assignmentKey(
          requirementId as string,
          (payload.assignee_actor_id as string | null) ?? null,
        ),
      ) ??
      rowIdOf(requirementId) ??
      caseId
    );
  }
  if (type === "assignment.reassigned") return rowIdOf(requirementId) ?? caseId;
  return caseId;
}

export type { DesiredAssignment };

export async function currentXid(tx: Tx, historyId: string): Promise<string | null> {
  const r = await one<{ xid: string }>(
    tx,
    sql`SELECT xid FROM case_history WHERE id = ${historyId}`,
  );
  return r?.xid ?? null;
}
