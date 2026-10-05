import type { Evaluation } from "@ofrecord/schemas";
import { askedOf } from "./evaluate/actions.ts";
import type { CaseAnalysis } from "./evaluate/requirements.ts";
import { milestoneDelta, reachedMilestones } from "./milestones.ts";
import type { CaseState, Reassignment } from "./state.ts";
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
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function assignments(analysis: CaseAnalysis, state: CaseState): Assignment[] {
  if (analysis.ended) return [];
  const out: Assignment[] = [];
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id);
    if (!a || !isActive(a) || !isPending(a.status)) continue;
    // The latest reassignment since the last reset decides: one naming Actors names them, and one
    // naming none returns the Requirement to its assignment policy.
    const latest = state.reassignments
      .filter((r) => r.requirementId === id && r.sequence > a.decisions.lastReset)
      .reduce<Reassignment | undefined>(
        (last, r) => (last && last.sequence > r.sequence ? last : r),
        undefined,
      );
    const reassigned = latest !== undefined && latest.actorIds !== null;
    const named = "members" in a.spec.assignment || reassigned;
    if (!named) {
      // The engine leaves barred Actors out of named Assignments; a pool names them so an inbox
      // never shows one what deciding would refuse (docs/product-principles.md, 3).
      const barred = [...new Set([...a.barred.keys(), ...a.decisions.deciders])].sort(byCodeUnit);
      out.push({
        requirementId: id,
        assigneeActorId: null,
        ...("role" in a.spec.assignment ? { assigneeRole: a.spec.assignment.role } : {}),
        ...(barred.length > 0 ? { barredActorIds: barred } : {}),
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

/** Derived-state events (docs/api-surface.md, Events). Payloads are the public shapes the stream carries. */
export interface CaseEvent {
  type: string;
  payload: Record<string, unknown>;
}

const key = (a: Assignment) => `${a.requirementId}:${a.assigneeActorId ?? "*"}`;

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
 * Requirement is gone, completed when it is satisfied by the pool or by the person asked, and no
 * longer needed otherwise.
 */
export function closedReason(
  evaluation: Evaluation,
  a: Pick<Assignment, "requirementId" | "assigneeActorId">,
): ClosedReason {
  const requirement = evaluation.requirements.find((r) => r.id === a.requirementId);
  const status = requirement?.status;
  const decided = requirement?.satisfiedBy.some((d) => d.deciderId === a.assigneeActorId);
  return evaluation.ended || status === undefined || isGone(status)
    ? "cancelled"
    : status === "satisfied" && (a.assigneeActorId === null || decided)
      ? "completed"
      : "no_longer_needed";
}

/**
 * The events a command's change of evaluation derives. Assignment events are the service's, derived
 * from the rows it opens and closes (packages/service, cases/projections.ts).
 */
export function events(
  before: { evaluation: Evaluation },
  after: { evaluation: Evaluation },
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
  return out;
}
