import type {
  assignmentStatuses,
  Evaluation,
  EventType,
  RequirementStatus,
} from "@ofrecord/schemas";
import { ownAskedOf } from "./evaluate/actions.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./evaluate/requirements.ts";
import { reachedMilestones } from "./milestones.ts";
import type { CaseState } from "./state.ts";
import { isActive, isGone, isPending } from "./status.ts";
import { byCodeUnit } from "./text.ts";

/** The desired Assignments for a Case (docs/data-model.md: Assignments are a projection). */
export interface Assignment {
  requirementId: string;
  /** Null means any eligible Actor. */
  assigneeActorId: string | null;
  /** The Role a pool Assignment waits on: set when the assignment policy is a Role and no Actor is named. */
  assigneeRole?: string;
  /**
   * Who a pool Assignment does not ask although they may hold its Role: those separation of duties
   * bars and those who already decided, sorted by code unit; absent when there are none.
   */
  barredActorIds?: string[];
  dueAt?: Date;
  /** Opened by the Requirement's escalation (docs/process-definition.md, Deadlines). */
  via?: "escalated";
}

/** An Assignment is keyed by its Requirement, assignee, and Role, so pools on two Roles are both asked. */
const key = (a: Assignment) =>
  `${a.requirementId}:${a.assigneeActorId ?? "*"}:${a.assigneeRole ?? ""}`;

/**
 * The Assignments a Requirement's escalation in force adds, when it adds anyone: a pool for a Role,
 * or one each for the Actors it names, barred Actors left out.
 */
function escalatedAssignments(a: RequirementAnalysis, barred: Set<string>): Assignment[] {
  const to = a.spec.escalation?.to;
  if (!a.escalated?.actorIds.length || !to) return [];
  const due = a.dueAt ? { dueAt: a.dueAt } : {};
  if ("role" in to)
    return [
      {
        requirementId: a.id,
        assigneeActorId: null,
        assigneeRole: to.role,
        ...(barred.size > 0 ? { barredActorIds: [...barred].sort(byCodeUnit) } : {}),
        ...due,
        via: "escalated",
      },
    ];
  return a.escalated.actorIds
    .filter((id) => !barred.has(id))
    .map((id) => ({ requirementId: a.id, assigneeActorId: id, ...due, via: "escalated" }));
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function assignments(analysis: CaseAnalysis, state: CaseState): Assignment[] {
  if (analysis.ended) return [];
  const out: Assignment[] = [];
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id);
    if (!a || !isActive(a) || !isPending(a.status)) continue;
    // A reassignment naming Actors names them; one naming none returns the Requirement to its policy.
    const named = "members" in a.spec.assignment || Boolean(a.reassignment?.actorIds);
    // The engine leaves barred Actors out of named Assignments; a pool names them so an inbox
    // never shows one what deciding would refuse (docs/product-principles.md, 3).
    const barred = new Set([...a.barred.keys(), ...a.decisions.deciders]);
    if (!named) {
      out.push({
        requirementId: id,
        assigneeActorId: null,
        ...("role" in a.spec.assignment ? { assigneeRole: a.spec.assignment.role } : {}),
        ...(barred.size > 0 ? { barredActorIds: [...barred].sort(byCodeUnit) } : {}),
        ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      });
    } else {
      for (const actorId of ownAskedOf(a, state)) {
        if (barred.has(actorId)) continue;
        out.push({
          requirementId: id,
          assigneeActorId: actorId,
          ...(a.dueAt ? { dueAt: a.dueAt } : {}),
        });
      }
    }
    out.push(...escalatedAssignments(a, barred));
  }
  return out;
}

export type ClosedReason = Exclude<(typeof assignmentStatuses)[number], "open">;

/** Derived-state events (docs/api-surface.md, Events). Payloads are the public shapes the stream carries. */
export interface CaseEvent {
  type: EventType;
  payload: Record<string, unknown>;
}

/**
 * The Requirements a `reassign` command moved: asked before and after, by a different set of
 * desired Assignments. The service closes and opens their rows as a reassignment.
 */
export function reassignedRequirements(before: Assignment[], after: Assignment[]): string[] {
  const keysOf = (list: Assignment[], id: string) =>
    list
      .filter((a) => a.requirementId === id)
      .map(key)
      .sort(byCodeUnit)
      .join();
  const asked = new Set(before.map((a) => a.requirementId));
  return [...new Set(after.map((a) => a.requirementId))].filter(
    (id) => asked.has(id) && keysOf(before, id) !== keysOf(after, id),
  );
}

/**
 * Why an Assignment the evaluation no longer wants closes: cancelled when the Case ended or the
 * Requirement is gone, completed when it is satisfied or vetoed by the pool or by the person asked,
 * and no longer needed otherwise.
 */
export function closedReason(
  evaluation: Evaluation,
  a: Pick<Assignment, "requirementId" | "assigneeActorId">,
): ClosedReason {
  const requirement = evaluation.requirements.find((r) => r.id === a.requirementId);
  const status = requirement?.status;
  const decided =
    requirement?.vetoedBy?.deciderId === a.assigneeActorId ||
    requirement?.satisfiedBy.some((d) => d.deciderId === a.assigneeActorId);
  return evaluation.ended || status === undefined || isGone(status)
    ? "cancelled"
    : (status === "satisfied" || status === "vetoed") && (a.assigneeActorId === null || decided)
      ? "completed"
      : "no_longer_needed";
}

/** The Stages whose status changed; none once the case ends, since `case.ended` says so for every Stage. */
function stageEvents(before: Evaluation, after: Evaluation): CaseEvent[] {
  if (after.ended) return [];
  const stages = new Map(before.stages.map((s) => [s.id, s.status]));
  return after.stages
    .filter((s) => stages.get(s.id) !== s.status)
    .map((s) => ({ type: "case.stage_changed", payload: { stage_id: s.id, status: s.status } }));
}

/**
 * The events a command's change of evaluation derives; a Requirement that ended with the case is
 * said by `case.ended`, as its Stages are. Assignment events are the service's, derived from the
 * rows it opens and closes (packages/service, cases/projections.ts).
 */
export function events(before: Evaluation, after: Evaluation): CaseEvent[] {
  const out: CaseEvent[] = [];
  const prior = new Map(before.requirements.map((r) => [r.id, r.status]));
  for (const r of after.requirements) {
    const old = prior.get(r.id);
    if (old !== r.status && r.status !== "ended") {
      out.push({
        type: "case.requirement_changed",
        payload: { requirement_id: r.id, from: old ?? null, to: r.status },
      });
    }
  }
  out.push(...stageEvents(before, after));
  // In the order of the Milestones after; one no longer defined is not reported lost.
  const was = new Set(reachedMilestones(before));
  for (const m of after.milestones) {
    if (m.reached === was.has(m.id)) continue;
    const type = m.reached ? "case.milestone_reached" : "case.milestone_lost";
    out.push({ type, payload: { milestone_id: m.id } });
  }
  if (after.ended && !before.ended) {
    out.push({ type: "case.ended", payload: { state: after.ended.state } });
  }
  if (before.ended && !after.ended) out.push({ type: "case.reopened", payload: {} });
  return out;
}

/**
 * What the `case_requirements.status` column stores: `blocked`, `ended`, and `needs_reconfirmation`
 * are derived, so they store as `open`, `open`, and `satisfied` (docs/case-model.md, Execution core).
 */
export function storedStatus(
  status: RequirementStatus,
): Exclude<RequirementStatus, "blocked" | "ended" | "needs_reconfirmation"> {
  if (status === "blocked" || status === "ended") return "open";
  if (status === "needs_reconfirmation") return "satisfied";
  return status;
}
