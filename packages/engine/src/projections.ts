import type { Evaluation } from "@ofrecord/schemas";
import { askedOf } from "./evaluate/actions.ts";
import type { CaseAnalysis } from "./evaluate/requirements.ts";
import { milestoneDelta, reachedMilestones } from "./milestones.ts";
import type { CaseState } from "./state.ts";
import { isActive, isGone, isPending } from "./status.ts";

/** The desired Assignments for a Case (docs/data-model.md: Assignments are a projection). */
export interface Assignment {
  requirementId: string;
  /** Null means any eligible Actor. */
  assigneeActorId: string | null;
  dueAt?: Date;
}

export function assignments(analysis: CaseAnalysis, state: CaseState): Assignment[] {
  if (analysis.ended) return [];
  const out: Assignment[] = [];
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id);
    if (!a || !isActive(a) || !isPending(a.status)) continue;
    const reassigned = state.reassignments.some(
      (r) => r.requirementId === id && r.sequence > a.decisions.lastReset && r.actorIds !== null,
    );
    const named = "members" in a.spec.assignment || reassigned;
    if (!named) {
      out.push({
        requirementId: id,
        assigneeActorId: null,
        ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      });
      continue;
    }
    for (const actorId of askedOf(a, state)) {
      if (a.barred.has(actorId) || a.decisions.deciders.has(actorId)) continue;
      out.push({
        requirementId: id,
        assigneeActorId: actorId,
        ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      });
    }
  }
  return out;
}

export type ClosedReason = "completed" | "no_longer_needed" | "cancelled";

/** How the stored Assignment rows must change: what to create, what to close and why, what was reassigned. */
export interface AssignmentChanges {
  created: Assignment[];
  closed: (Assignment & { reason: ClosedReason })[];
  reassigned: string[];
}

/** Derived-state events (docs/api-surface.md, Events). Payloads are the public shapes the stream carries. */
export interface CaseEvent {
  type: string;
  payload: Record<string, unknown>;
}

const key = (a: Assignment) => `${a.requirementId}:${a.assigneeActorId ?? "*"}`;

/**
 * `reassigning` is true for a `reassign` command: an Assignment that moves to someone else is then
 * reassigned rather than closed and created.
 */
export function assignmentChanges(
  before: { evaluation: Evaluation; assignments: Assignment[] },
  after: { evaluation: Evaluation; assignments: Assignment[] },
  reassigning: boolean,
): AssignmentChanges {
  const oldKeys = new Map(before.assignments.map((a) => [key(a), a]));
  const newKeys = new Map(after.assignments.map((a) => [key(a), a]));
  const created: Assignment[] = [];
  const closed: AssignmentChanges["closed"] = [];
  const reassigned = new Set<string>();
  for (const [k, a] of newKeys) {
    if (oldKeys.has(k)) continue;
    const existed = before.assignments.some((b) => b.requirementId === a.requirementId);
    if (reassigning && existed) reassigned.add(a.requirementId);
    else created.push(a);
  }
  for (const [k, a] of oldKeys) {
    if (newKeys.has(k)) continue;
    const stillAsked = after.assignments.some((n) => n.requirementId === a.requirementId);
    if (reassigning && stillAsked) {
      reassigned.add(a.requirementId);
      continue;
    }
    const requirement = after.evaluation.requirements.find((r) => r.id === a.requirementId);
    const status = requirement?.status;
    const decided = requirement?.satisfiedBy.some((d) => d.deciderId === a.assigneeActorId);
    const reason: ClosedReason =
      after.evaluation.ended || status === undefined || isGone(status)
        ? "cancelled"
        : status === "satisfied" && (a.assigneeActorId === null || decided)
          ? "completed"
          : "no_longer_needed";
    closed.push({ ...a, reason });
  }
  return { created, closed, reassigned: [...reassigned] };
}

export function events(
  before: { evaluation: Evaluation; assignments: Assignment[] },
  after: { evaluation: Evaluation; assignments: Assignment[] },
  reassigning: boolean,
): CaseEvent[] {
  const out: CaseEvent[] = [];
  const prior = new Map(before.evaluation.requirements.map((r) => [r.id, r.status]));
  for (const r of after.evaluation.requirements) {
    const old = prior.get(r.id);
    if (old !== r.status) {
      out.push({
        type: "case.requirement_changed",
        payload: { requirement_id: r.id, from: old ?? null, to: r.status },
      });
    }
  }
  const stages = new Map(before.evaluation.stages.map((s) => [s.id, s.status]));
  for (const s of after.evaluation.stages) {
    if (stages.get(s.id) !== s.status) {
      out.push({ type: "case.stage_changed", payload: { stage_id: s.id, status: s.status } });
    }
  }
  const delta = milestoneDelta(
    reachedMilestones(before.evaluation),
    reachedMilestones(after.evaluation),
  );
  const reached = new Set(delta.reached);
  const lost = new Set(delta.lost);
  // In the order of the Milestones after; one no longer defined is not reported lost.
  for (const m of after.evaluation.milestones) {
    if (reached.has(m.id)) {
      out.push({ type: "case.milestone_reached", payload: { milestone_id: m.id } });
    }
    if (lost.has(m.id)) {
      out.push({ type: "case.milestone_lost", payload: { milestone_id: m.id } });
    }
  }
  if (after.evaluation.ended && !before.evaluation.ended) {
    out.push({ type: "case.ended", payload: { state: after.evaluation.ended.state } });
  }
  const changes = assignmentChanges(before, after, reassigning);
  for (const a of changes.created) {
    out.push({
      type: "assignment.created",
      payload: { requirement_id: a.requirementId, assignee_actor_id: a.assigneeActorId },
    });
  }
  for (const a of changes.closed) {
    out.push({
      type: "assignment.closed",
      payload: {
        requirement_id: a.requirementId,
        assignee_actor_id: a.assigneeActorId,
        reason: a.reason,
      },
    });
  }
  for (const requirementId of changes.reassigned) {
    out.push({ type: "assignment.reassigned", payload: { requirement_id: requirementId } });
  }
  return out;
}
