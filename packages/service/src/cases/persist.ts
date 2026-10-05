import { uuidv7 } from "@ofrecord/db/ids";
import {
  emptyEvaluation,
  type HistoryEntry,
  type Result,
  type Started,
  storedStatus,
} from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { emitEvents, type OutboundEvent } from "../events.ts";
import { noticeOpenedAssignments, type Returning } from "../notifications/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { exactlyOne, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { withHistorySentences } from "./history-names.ts";
import type { LoadedCase } from "./load-state.ts";
import {
  assignmentEvents,
  type Reconciled,
  type ReconcileInput,
  reconcileAssignments,
} from "./projections.ts";
import { historyColumns } from "./rows.ts";

/**
 * Persists what the engine decided, in the order the keys allow (docs/data-model.md, History and
 * Decisions): the history row first, then the Requirement rows it names, then the Decision,
 * Evidence, supersessions, the Case's end, and the Assignments, reconciled as a projection repair
 * reconciles them, with their notices. The events come last, from `emit`, which the caller runs once
 * everything else in its transaction is done: emitting takes the Organization's events lock, held
 * until commit, so every other event writer of the Organization waits from then on.
 */
export interface PersistInput {
  ctx: OperationContext;
  loaded: Pick<LoadedCase, "row" | "projectId" | "requirementRowIds">;
  result: Result | Started;
  /** The history row's id, minted before the engine ran so the rows it creates can name it. */
  historyId: string;
  /** For `set-fact`, the value row's id, minted beforehand. */
  attributeValueId?: string;
  processVersionId: string;
  /** `case_history.command`: the registry name with underscores. */
  command: string;
  idempotencyKey?: string;
  /**
   * The entry's instant, from `entryInstant` once the Case is locked, and the one the engine ran
   * with: the history row, the Decision, the Case's end, the rows' timestamps, and the events all
   * record it, so a live read and a read as of it agree.
   */
  now: Date;
}

/** A command's events still to write, and its history row's transaction id. */
export interface Persisted {
  xid: string;
  /** Writes the entry's events, answering their ids; the last write of the transaction. */
  emit(): Promise<string[]>;
}

/** What `run` and `startCase` produce, read the same way. */
interface Outputs {
  before: Evaluation;
  after: Evaluation;
  entry: HistoryEntry;
  decision: Result["decision"];
  evidence: Result["evidence"];
  supersedesEvidenceId: string | undefined;
  supersededDecisionIds: string[];
}

const outputsOf = (r: Result | Started): Outputs =>
  "before" in r
    ? {
        before: r.before,
        after: r.after,
        entry: r.entry,
        decision: r.decision,
        evidence: r.evidence,
        supersedesEvidenceId: r.supersedesEvidenceId,
        supersededDecisionIds: r.supersededDecisionIds,
      }
    : {
        before: emptyEvaluation,
        after: r.evaluation,
        entry: r.entry,
        decision: undefined,
        evidence: r.evidence,
        supersedesEvidenceId: undefined,
        supersededDecisionIds: [],
      };

interface Writer {
  tx: Tx;
  scope: Scope;
  channel: string;
  caseId: string;
  projectId: string;
  historyId: string;
  rowIdOf(requirementId: string | undefined): string | null;
}

export async function persistResult(input: PersistInput): Promise<Persisted> {
  const { ctx, loaded, result } = input;
  const out = outputsOf(result);
  const sequence = result.state.lastSequence;
  // Requirement rows that do not exist yet get their ids now: the history row may name one.
  const requirementRowIds = new Map(loaded.requirementRowIds);
  for (const r of out.after.requirements) {
    if (!requirementRowIds.has(r.id)) requirementRowIds.set(r.id, uuidv7());
  }
  const w: Writer = {
    tx: ctx.tx,
    scope: { ...scopeOf(ctx), now: input.now },
    channel: ctx.channel,
    caseId: loaded.row.id,
    projectId: loaded.projectId,
    historyId: input.historyId,
    rowIdOf: (requirementId) =>
      requirementId ? (requirementRowIds.get(requirementId) ?? null) : null,
  };

  const xid = await insertHistory(w, input, out.entry, sequence);
  await upsertCaseRequirements(w, result, out.after, loaded.requirementRowIds, requirementRowIds);
  if (out.decision) await insertDecision(w, out, ctx.actor.displayName, result.state.names.actors);
  if (out.evidence) await insertEvidence(w, out.evidence, out.supersedesEvidenceId);
  if (out.supersededDecisionIds.length) {
    await w.tx.execute(
      sql`UPDATE decisions SET superseded_by_history_id = ${w.historyId}
           WHERE id = ANY(${uuidArray(out.supersededDecisionIds)}) AND superseded_by_history_id IS NULL`,
    );
  }
  await updateCaseRow(w, loaded.row.process_version_id, input.processVersionId, result.ended);
  const reconcile: ReconcileInput = {
    caseId: w.caseId,
    projectId: w.projectId,
    rowIdOf: w.rowIdOf,
    desired: result.assignments,
    evaluation: out.after,
    reassigned: result.reassigned,
    historyId: w.historyId,
  };
  const done = await reconcileAssignments(w.tx, w.scope, reconcile);
  await noticeOpenedAssignments(w.tx, w.scope, {
    projectId: w.projectId,
    caseId: w.caseId,
    opened: done.opened,
    before: out.before,
    after: out.after,
    returning: returningOf(out.decision, result.state.changes),
    skipActorId: w.scope.actorId,
  });
  return {
    xid,
    emit: () => emitCaseEvents(w, input, out, result.events, done, reconcile),
  };
}

/** The Return a Decision recorded: who, why, from which Requirement, and what it reopened. */
function returningOf(
  decision: Outputs["decision"],
  changes: Result["state"]["changes"],
): Returning | undefined {
  if (decision?.effect !== "returns") return undefined;
  const requirementIds = changes.flatMap((c) =>
    c.kind === "returned" && c.decisionId === decision.id ? [c.requirementId] : [],
  );
  if (requirementIds.length === 0) return undefined;
  return {
    byActorId: decision.deciderId,
    ...(decision.rationale ? { rationale: decision.rationale } : {}),
    fromRequirementId: decision.requirementId,
    requirementIds,
  };
}

async function insertHistory(
  w: Writer,
  input: PersistInput,
  entry: HistoryEntry,
  sequence: number,
): Promise<string> {
  const { xid } = await exactlyOne<{ xid: string }>(
    w.tx,
    sql`INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, case_requirement_id, attribute_value_id,
          actor_id, authority, on_behalf_of_actor_id, channel, reason, enforcement, requirement_statuses_before, requirement_statuses_after,
          milestones_before, milestones_after, evidence_ids, policy_version_ids, occurred_at, idempotency_key, detail, created_by_actor_id)
        VALUES (${w.historyId}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${input.processVersionId}, ${sequence}, ${input.command},
          ${w.rowIdOf(entry.requirementId)}, ${input.attributeValueId ?? null},
          ${w.scope.actorId}, ${entry.authority}, NULL, ${w.channel}, ${entry.reason ?? null}, ${entry.enforcement ?? null},
          ${jsonb(entry.requirementStatusesBefore)}, ${jsonb(entry.requirementStatusesAfter)},
          ${textArray(entry.milestonesBefore)}, ${textArray(entry.milestonesAfter)}, ${uuidArray(entry.evidenceIds)}, ${uuidArray(entry.policyVersionIds)},
          ${w.scope.now}, ${input.idempotencyKey ?? null}, ${jsonb(entry.detail)}, ${w.scope.actorId})
        RETURNING xid`,
    "history entry",
  );
  return xid;
}

/**
 * One `case_requirements` row per Requirement the evaluation knows, with the stored status: new
 * rows inserted, the rest updated in one statement where they differ. A row is closed by this
 * entry when it leaves `open` or `not_applicable`, and keeps the entry that closed it otherwise.
 */
async function upsertCaseRequirements(
  w: Writer,
  result: Result | Started,
  after: Evaluation,
  existing: ReadonlyMap<string, string>,
  requirementRowIds: Map<string, string>,
): Promise<void> {
  const catalog = RequirementCatalog.of(result.state.definition, result.state.changes);
  const wanted = after.requirements.map((r) => ({
    id: requirementRowIds.get(r.id) as string,
    requirement_id: r.id,
    kind: r.kind,
    enforcement: r.enforcement,
    status: storedStatus(r.status),
    awaiting: r.status === "needs_reconfirmation",
    origin: r.origin,
    spec: r.origin === "added" ? (catalog.changedSpec(r.id) ?? null) : null,
    opened_at: result.state.openedAt[r.id] ?? null,
    due_at: r.dueAt ?? null,
  }));
  for (const r of wanted.filter((r) => !existing.has(r.requirement_id))) {
    await w.tx.execute(
      sql`INSERT INTO case_requirements (id, organization_id, project_id, case_id, requirement_id, kind, enforcement, status, awaiting_reconfirmation, origin, spec, opened_at, due_at, created_by_history_id, closed_by_history_id, created_by_actor_id)
          VALUES (${r.id}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${r.requirement_id}, ${r.kind}, ${r.enforcement}, ${r.status}, ${r.awaiting}, ${r.origin}, ${r.spec ? jsonb(r.spec) : null}, ${r.opened_at}, ${r.due_at}, ${w.historyId},
                  ${r.status === "open" || r.status === "not_applicable" ? null : w.historyId}, ${w.scope.actorId})`,
    );
  }
  const updates = wanted.filter((r) => existing.has(r.requirement_id));
  if (updates.length === 0) return;
  await w.tx.execute(
    sql`UPDATE case_requirements cr
           SET status = u.status, awaiting_reconfirmation = u.awaiting, enforcement = u.enforcement, kind = u.kind, origin = u.origin,
               spec = COALESCE(u.spec, cr.spec), opened_at = u.opened_at, due_at = u.due_at,
               closed_by_history_id = CASE WHEN u.status IN ('open', 'not_applicable') THEN NULL
                 WHEN cr.status IN ('open', 'not_applicable') OR cr.closed_by_history_id IS NULL THEN ${w.historyId}::uuid
                 ELSE cr.closed_by_history_id END
          FROM jsonb_to_recordset(${jsonb(updates)}) AS u(id uuid, status text, awaiting boolean, enforcement text, kind text, origin text, spec jsonb, opened_at timestamptz, due_at timestamptz)
         WHERE cr.id = u.id
           AND ((cr.status, cr.awaiting_reconfirmation, cr.enforcement, cr.kind, cr.origin, cr.opened_at, cr.due_at, cr.closed_by_history_id IS NULL)
                  IS DISTINCT FROM (u.status, u.awaiting, u.enforcement, u.kind, u.origin, u.opened_at, u.due_at, u.status IN ('open', 'not_applicable'))
                OR (u.spec IS NOT NULL AND cr.spec IS DISTINCT FROM u.spec))`,
  );
}

async function insertDecision(
  w: Writer,
  out: Outputs,
  actorDisplayName: string,
  actorNames: Record<string, string>,
): Promise<void> {
  const d = out.decision as NonNullable<Outputs["decision"]>;
  const requirement =
    out.before.requirements.find((r) => r.id === d.requirementId) ??
    out.after.requirements.find((r) => r.id === d.requirementId);
  await w.tx.execute(
    sql`INSERT INTO decisions (id, organization_id, project_id, case_id, case_requirement_id, history_id, requirement_name_snapshot, outcome, effect,
          actor_id, actor_display_name_snapshot, authority, on_behalf_of_actor_id, channel, rationale, evidence_ids, policy_version_ids, due_at_snapshot,
          reconfirms_decision_id, occurred_at, created_by_actor_id)
        VALUES (${d.id}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${w.rowIdOf(d.requirementId)}, ${w.historyId}, ${requirement?.name ?? d.requirementId}, ${d.outcome}, ${d.effect},
          ${d.actorId}, ${actorNames[d.actorId] ?? actorDisplayName}, ${d.authority}, ${d.deciderId === d.actorId ? null : d.deciderId}, ${w.channel},
          ${d.rationale ?? null}, ${uuidArray(d.evidenceIds)}, ${uuidArray(d.policyVersionIds)}, ${d.dueAt ?? null}, ${d.reconfirmsDecisionId ?? null}, ${w.scope.now}, ${w.scope.actorId})`,
  );
}

async function insertEvidence(
  w: Writer,
  item: NonNullable<Outputs["evidence"]>,
  supersedesEvidenceId: string | undefined,
): Promise<void> {
  await w.tx.execute(
    sql`INSERT INTO evidence (id, organization_id, project_id, case_id, case_requirement_id, kind, document_version_id, document_id, form_response_id, role, supersedes_evidence_id, channel, history_id, created_by_actor_id)
        VALUES (${item.id}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${w.rowIdOf(item.requirementId)}, ${item.kind}, ${item.documentVersionId ?? null},
                (SELECT document_id FROM document_versions WHERE id = ${item.documentVersionId ?? null}::uuid), ${item.formResponseId ?? null},
                ${item.role ?? null}, ${supersedesEvidenceId ?? null}, ${w.channel}, ${w.historyId}, ${w.scope.actorId})`,
  );
}

async function updateCaseRow(
  w: Writer,
  currentVersionId: string,
  processVersionId: string,
  ended: Result["ended"],
): Promise<void> {
  if (processVersionId !== currentVersionId) {
    await w.tx.execute(
      sql`UPDATE cases SET process_version_id = ${processVersionId} WHERE id = ${w.caseId}`,
    );
  }
  if (ended) {
    await w.tx.execute(
      sql`UPDATE cases SET final_state = ${ended.state}, ended_at = ${w.scope.now} WHERE id = ${w.caseId} AND final_state IS NULL`,
    );
  }
}

async function emitCaseEvents(
  w: Writer,
  input: PersistInput,
  out: Outputs,
  derived: Result["events"],
  assignments: Reconciled,
  reconcile: ReconcileInput,
): Promise<string[]> {
  // The entry as `get-case-history` reads it, naming everyone, so the payload is the read.
  const [entry] = await withHistorySentences(
    input.ctx,
    w.caseId,
    await rows<Parameters<typeof withHistorySentences>[2][number]>(
      w.tx,
      sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id WHERE h.id = ${w.historyId}`,
    ),
    undefined,
  );
  const events: OutboundEvent[] = [
    {
      type: "case.command_applied",
      subjectId: w.caseId,
      projectId: w.projectId,
      caseId: w.caseId,
      payload: serialize(entry) as Record<string, unknown>,
    },
  ];
  if (out.evidence) {
    events.push({
      type: "evidence.added",
      subjectId: out.evidence.id,
      projectId: w.projectId,
      caseId: w.caseId,
      payload: {
        evidence_id: out.evidence.id,
        case_id: w.caseId,
        requirement_id: out.evidence.requirementId ?? null,
        kind: out.evidence.kind,
      },
    });
  }
  for (const e of derived) {
    events.push({
      type: e.type,
      // A Requirement's change names its row; every other derived event names the Case.
      subjectId:
        (e.type === "case.requirement_changed"
          ? w.rowIdOf(e.payload.requirement_id as string)
          : null) ?? w.caseId,
      projectId: w.projectId,
      caseId: w.caseId,
      payload: e.payload,
    });
  }
  events.push(...assignmentEvents(assignments, reconcile));
  return emitEvents(w.tx, w.scope, events);
}
