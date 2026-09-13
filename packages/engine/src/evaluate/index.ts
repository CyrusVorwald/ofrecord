import type {
  Evaluation,
  MilestoneEvaluation,
  RequirementEvaluation,
  StageEvaluation,
} from "@ofrecord/schemas";
import { normalize } from "../definition.ts";
import type { Actor, CaseState, Decision } from "../state.ts";
import { actionsFor } from "./actions.ts";
import {
  barredSentences,
  blockers,
  decisionRef,
  milestoneExplanation,
  remaining,
  stageExplanation,
  statusExplanation,
  triggerSentence,
  waitingOn,
  whyRequired,
} from "./explain.ts";
import { analyzeCase, type CaseAnalysis, type RequirementAnalysis } from "./requirements.ts";

export type { CaseAnalysis, RequirementAnalysis };
export { analyzeCase };

/** One pure function over the Case state (docs/case-model.md, Evaluation). */
export function evaluate(state: CaseState, now: Date, actor?: Actor): Evaluation {
  const analysis = analyzeCase(state, now, normalize(state.definition));
  return render(analysis, state, now, actor);
}

export function render(
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  actor?: Actor,
): Evaluation {
  const requirements: RequirementEvaluation[] = analysis.order.map((id) => {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    const satisfying = a.decisions.counted.filter(
      (d) => d.effect === "satisfies" && !a.decisions.affected.has(d.id),
    );
    const eligibleAll = state.eligibility[id] ?? [];
    const barred = a.present && a.applies ? barredSentences(a, analysis, state) : [];
    const barredIds = new Set(barred.map((b) => b.actorId));
    const changedBy = a.removedBy ?? (a.addedBy && !a.addedBy.byMigration ? a.addedBy : undefined);
    return {
      id,
      name: a.spec.name,
      kind: a.spec.kind,
      enforcement: a.spec.enforcement,
      origin: a.origin,
      status: a.status,
      whyRequired: whyRequired(a, state, now),
      blockedBy: [
        ...a.blockedByRequirements,
        ...a.blockedByMilestones.map((m) => `m:${m}`),
        ...a.pendingReturns.map((r) => r.requirementId),
      ],
      satisfiedBy: satisfying.map(decisionRef),
      needsReconfirmation: [...a.decisions.affected].flatMap(([decisionId, triggers]) => {
        const d = a.decisions.counted.find((x) => x.id === decisionId) as Decision;
        return triggers.map((t) => ({
          decision: decisionRef(d),
          trigger: triggerSentence(t, d, a, analysis, state),
        }));
      }),
      ...(a.waiver
        ? {
            waivedBy: {
              actorId: a.waiver.by,
              reason: a.waiver.reason,
              at: a.waiver.at.toISOString(),
            },
          }
        : {}),
      ...(changedBy
        ? {
            changedBy: {
              kind: changedBy.kind,
              actorId: changedBy.by,
              ...(changedBy.reason ? { reason: changedBy.reason } : {}),
              at: changedBy.at.toISOString(),
            },
          }
        : {}),
      remaining: remaining(a),
      ...(a.dueAt ? { dueAt: a.dueAt.toISOString() } : {}),
      overdue: a.overdue,
      waitingOn: a.present && a.applies ? waitingOn(a, state).filter((x) => !barredIds.has(x)) : [],
      eligible: eligibleAll.filter((x) => !barredIds.has(x)),
      barred,
      evidence: {
        needs: a.evidence.needs,
        missing: a.evidence.missing,
        stale: a.evidence.stale,
        superseded: a.evidence.superseded,
      },
      outcomes: a.spec.outcomes.map((o) => ({ name: o.name, effect: o.effect })),
      explanation: statusExplanation(a, analysis, state, now),
    };
  });

  const milestones: MilestoneEvaluation[] = [...analysis.normalized.milestones.values()].map(
    (m) => {
      const status = analysis.milestones.get(m.id) ?? { reached: false, blockedBy: [] };
      return {
        id: m.id,
        name: m.name,
        reached: status.reached,
        blockedBy: status.blockedBy,
        ...(m.final ? { final: m.final } : {}),
        explanation: milestoneExplanation(m.id, analysis),
      };
    },
  );

  const stages: StageEvaluation[] = [...analysis.normalized.stages.values()].map((s) => {
    const entered = !s.entersWhen || (analysis.milestones.get(s.entersWhen)?.reached ?? false);
    const complete = analysis.milestones.get(s.completesAt)?.reached ?? false;
    const status = complete ? "complete" : entered ? "active" : "not_entered";
    const open = s.requirements.filter((id) => {
      const st = analysis.requirements.get(id)?.status;
      return st === "open" || st === "blocked" || st === "needs_reconfirmation";
    });
    return {
      id: s.id,
      name: s.name,
      status,
      open,
      explanation: stageExplanation(status, s.name, open, s.entersWhen, analysis),
    };
  });

  return {
    requirements,
    stages,
    milestones,
    ...(analysis.ended
      ? {
          ended: {
            state: analysis.ended.state,
            ...(analysis.ended.reason ? { reason: analysis.ended.reason } : {}),
            at: analysis.ended.at.toISOString(),
          },
        }
      : {}),
    blockers: blockers(analysis, state, now),
    actions: actor ? actionsFor(analysis, state, actor, now) : [],
  };
}
