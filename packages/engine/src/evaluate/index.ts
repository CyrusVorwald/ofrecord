import type {
  ChecklistLine,
  Evaluation,
  MilestoneEvaluation,
  RequirementEvaluation,
  StageEvaluation,
} from "@ofrecord/schemas";
import { milestoneNode, needsRationale } from "../definition.ts";
import type { Actor, CaseState, Decision } from "../state.ts";
import { isActive, isPending, isWorkable } from "../status.ts";
import { actionsFor } from "./actions.ts";
import { checklistOf, checklistSummary } from "./checklist.ts";
import { satisfyingDecisions } from "./decisions.ts";
import {
  askSentence,
  barredSentences,
  blockers,
  conditionEvaluations,
  conditionWords,
  decisionRef,
  dueSentenceOf,
  headline,
  milestoneExplanation,
  pausedWaiting,
  reasonHelp,
  remaining,
  stageExplanation,
  statusExplanation,
  triggerSentence,
  waitingOn,
  whyRequired,
  whyYouMayAct,
} from "./explain.ts";
import { noOneInvitedSentence, uninvitedPartyOf } from "./names.ts";
import { analyze, type CaseAnalysis, type RequirementAnalysis } from "./requirements.ts";

/**
 * One pure function over the Case state (docs/case-model.md, Evaluation). `actor` gives the actions
 * open to that Actor; `reader`, the Actor the explanations are shown to, whom they call "you".
 */
export function evaluate(state: CaseState, now: Date, actor?: Actor, reader?: string): Evaluation {
  return render(analyze(state, now), state, now, actor, reader);
}

/**
 * Who took an active Requirement still to be worked from its pool (2): the one Actor its
 * reassignment in force names, when they claimed it; undefined otherwise, and once the Case ended.
 */
const claimantOf = (a: RequirementAnalysis, analysis: CaseAnalysis): string | undefined =>
  isActive(a) && !analysis.ended && isWorkable(a.status) && a.reassignment?.byClaim
    ? a.reassignment.actorIds?.[0]
    : undefined;

/**
 * What each active Requirement asks of `actor`, who reads it, and its deadline, as a list of their
 * assignments shows them, from one analysis: `ask` as `askSentence` words it, the deadline as the
 * evaluation's `dueSentence` and, for a deadline that is a day, the day it names (`dueOn`), whether
 * the actions let them take its pool, and who took it (2).
 */
export function asks(
  state: CaseState,
  now: Date,
  actor: Actor,
): Map<
  string,
  {
    ask: string | null;
    /** While a Return it made waits, what it waits for: "Waiting for Quote and justification to be resubmitted." */
    waiting: string | null;
    /** Whether something holds it: a dependency, its Stage, a pending Return, or its opening day; `ask` then says what. */
    blocked: boolean;
    dueSentence: string | null;
    dueOn: string | null;
    claimable: boolean;
    claimedBy: string | null;
  }
> {
  const analysis = analyze(state, now);
  const actions = actionsFor(analysis, state, actor, now);
  return new Map(
    analysis.order.map((id) => {
      const a = analysis.requirements.get(id) as RequirementAnalysis;
      return [
        id,
        {
          ask: askSentence(a, analysis, state, actions, actor.id),
          waiting: a.paused ? pausedWaiting(a.paused) : null,
          blocked: a.status === "blocked",
          dueSentence: dueSentenceOf(a, state, now),
          dueOn: (isWorkable(a.status) && a.dueAt && a.dueOn) || null,
          claimable: actions.some(
            (x) => x.command === "claim-assignment" && x.requirementId === id && !x.release,
          ),
          claimedBy: claimantOf(a, analysis) ?? null,
        },
      ];
    }),
  );
}

/** Since when a Requirement's deadline is paused, while a Return it made waits (owner decision 2026-10-21). */
const pausedSinceOf = (a: RequirementAnalysis) =>
  a.paused ? { pausedSince: a.paused.since.toISOString() } : {};

export function render(
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  actor?: Actor,
  reader?: string,
): Evaluation {
  const actions = actor ? actionsFor(analysis, state, actor, now) : [];
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const requirements: RequirementEvaluation[] = analysis.order.map((id) => {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    const satisfying = satisfyingDecisions(a.decisions);
    const active = isActive(a) && !analysis.ended;
    const barred = active ? barredSentences(a, analysis, state, reader) : [];
    const barredIds = new Set(barred.map((b) => b.actorId));
    // A Condition's Requirements say who set them in `whyRequired`; they were not added by command.
    const changedBy = a.removedBy ?? (a.origin === "added" ? a.addedBy : undefined);
    const waiting = active && isWorkable(a.status) ? waitingOn(a) : [];
    const claimedBy = claimantOf(a, analysis);
    // The sentence its explanation says while no one of its Party is invited, which the case page links (2).
    const uninvited = active && isPending(a.status) ? uninvitedPartyOf(a, state) : undefined;
    const acts = actions.filter(
      (x) => x.requirementId === id && (x.command === "decide" || x.command === "reconfirm"),
    );
    const mayAct = (reader !== undefined && waiting.includes(reader)) || acts.length > 0;
    // A delegate who may act only for a delegator reads the delegation as their reason (2).
    const onBehalfOf = acts.some((x) => !x.onBehalfOf) ? undefined : acts[0]?.onBehalfOf;
    const outcomes = a.spec.outcomes.map((o) => ({
      name: o.name,
      effect: o.effect,
      rationaleRequired: needsRationale(o.effect),
      ...(o.effect === "satisfies_with_condition" && o.condition
        ? { conditionHint: o.condition.text }
        : {}),
    }));
    return {
      id,
      name: a.spec.name,
      kind: a.spec.kind,
      enforcement: a.spec.enforcement,
      origin: a.origin,
      status: a.status,
      stageId: a.spec.stageId ?? null,
      whyRequired: a.condition
        ? conditionWords(a, analysis, state, reader).why
        : whyRequired(a, state, now, reader),
      whyYouMayAct: whyYouMayAct(a, state, reader, mayAct, now, onBehalfOf),
      blockedBy: [
        ...a.blockedByRequirements,
        ...a.blockedByMilestones.map(milestoneNode),
        ...a.pendingReturns.map((r) => r.requirementId),
      ],
      satisfiedBy: satisfying.map(decisionRef),
      needsReconfirmation: [...a.decisions.affected].flatMap(([decisionId, triggers]) => {
        const d = a.decisions.counted.find((x) => x.id === decisionId) as Decision;
        return triggers.map((t) => ({
          decision: decisionRef(d),
          trigger: triggerSentence(t, d, a, analysis, state, reader),
        }));
      }),
      ...(a.decisions.veto ? { vetoedBy: decisionRef(a.decisions.veto) } : {}),
      ...(claimedBy ? { claimedBy } : {}),
      ...(uninvited
        ? {
            noOneInvited: {
              partyRecordId: uninvited.recordId,
              sentence: noOneInvitedSentence(uninvited.name),
            },
          }
        : {}),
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
      ...(a.dueOn ? { dueOn: a.dueOn } : {}),
      dueSentence: dueSentenceOf(a, state, now),
      overdue: a.overdue,
      ...pausedSinceOf(a),
      waitingOn: waiting,
      eligible: a.eligible.filter((x) => !barredIds.has(x)),
      barred,
      evidence: {
        needs: a.evidence.needs,
        // A case that ended needs nothing more.
        missing: analysis.ended ? [] : a.evidence.missing,
        stale: a.evidence.stale,
        superseded: a.evidence.superseded,
        accepts: a.evidence.accepts,
      },
      outcomes,
      reasonHelp: reasonHelp(outcomes),
      explanation: statusExplanation(a, analysis, state, reader),
      ...withSummary(checklistOf(a, analysis, state, now, reader, mayAct)),
    };
  });

  const milestones: MilestoneEvaluation[] = [...analysis.normalized.milestones.values()].map(
    (m) => {
      const status = analysis.milestones.get(m.id) as { reached: boolean; blockedBy: string[] };
      return {
        id: m.id,
        name: m.name,
        reached: status.reached,
        blockedBy: status.blockedBy,
        ...(m.final ? { final: m.final } : {}),
        explanation: milestoneExplanation(m.id, analysis, state, reader),
      };
    },
  );

  const stages: StageEvaluation[] = [...analysis.normalized.stages.values()].map((s) => {
    const entered = !s.entersWhen || (analysis.milestones.get(s.entersWhen)?.reached ?? false);
    const complete = analysis.milestones.get(s.completesAt)?.reached ?? false;
    const status = complete
      ? "complete"
      : analysis.ended
        ? "ended"
        : entered
          ? "active"
          : "not_entered";
    const open = s.requirements.filter((id) => {
      const st = analysis.requirements.get(id)?.status;
      return st !== undefined && isWorkable(st);
    });
    return {
      id: s.id,
      name: s.name,
      status,
      open,
      explanation: stageExplanation({ ...s, status, open }, analysis),
    };
  });

  const conditions = conditionEvaluations(analysis, state, reader);
  return {
    requirements,
    ...(conditions.length ? { conditions } : {}),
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
    blockers: blockers(analysis, state, now, reader),
    ...headline(analysis, state, reader),
    actions,
  };
}

/** A requirement's conditions with the line above them, which is absent with none. */
export function withSummary(checklist: ChecklistLine[]) {
  const summary = checklistSummary(checklist);
  return { checklist, ...(summary ? { checklistSummary: summary } : {}) };
}
