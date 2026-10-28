import type {
  Action,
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
  sentTo as sentToFrom,
  stageExplanation,
  statusExplanation,
  triggerSentence,
  waitingOn,
  whereItStands,
  whoDecides,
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

/** Whom the case now waits on but `reader`, for a submission's toast (wave 7); null for no one. */
export const sentTo = (state: CaseState, now: Date, reader: string): string | null =>
  sentToFrom(analyze(state, now), state, reader);

/**
 * Who took an active Requirement still to be worked from its pool (2): the one Actor its
 * reassignment in force names, when they claimed it; undefined otherwise, and once the Case ended.
 */
const claimantOf = (a: RequirementAnalysis, analysis: CaseAnalysis): string | undefined =>
  isActive(a) && !analysis.ended && isWorkable(a.status) && a.reassignment?.byClaim
    ? a.reassignment.actorIds?.[0]
    : undefined;

/**
 * Whom each Requirement asks before its escalation, by id, as `asking` reads it: the reassignment
 * in force, else its policy's eligible Actors. An escalation's Assignment tells those it adds beyond
 * these, and an overdue notice goes to these (docs/api-surface.md, Notices).
 */
export function askedBeforeEscalation(state: CaseState, now: Date): Map<string, string[]> {
  const analysis = analyze(state, now);
  return new Map(
    analysis.order.map((id) => {
      const a = analysis.requirements.get(id) as RequirementAnalysis;
      return [id, a.reassignment?.actorIds ?? state.eligibility[id] ?? []];
    }),
  );
}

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
    /** While a Return it made waits, what it waits for: "Waiting for Quote to be resubmitted." */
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

/** `{ [key]: value }`, or nothing when it is null. */
const optional = <K extends string>(key: K, value: string | null) =>
  value === null ? {} : ({ [key]: value } as Record<K, string>);

/** Whom it waits on, who may decide it, and who is barred and why, while it is active. */
const whoOf = (
  a: RequirementAnalysis,
  active: boolean,
  analysis: CaseAnalysis,
  state: CaseState,
  reader: string | undefined,
) => {
  const barred = active ? barredSentences(a, analysis, state, reader) : [];
  const barredIds = new Set(barred.map((b) => b.actorId));
  return {
    waitingOn: active && isWorkable(a.status) ? waitingOn(a) : [],
    eligible: a.eligible.filter((x) => !barredIds.has(x)),
    barred,
  };
};

/**
 * Whether the reader may act on Requirement `id`, waited on or offered a decision, and for whom
 * when they may act only for a delegator, which they then read as their reason (2).
 */
const readerActs = (
  actions: readonly Action[],
  id: string,
  waiting: readonly string[],
  reader: string | undefined,
) => {
  const acts = actions.filter(
    (x) => x.requirementId === id && (x.command === "decide" || x.command === "reconfirm"),
  );
  return {
    mayAct: (reader !== undefined && waiting.includes(reader)) || acts.length > 0,
    onBehalfOf: acts.some((x) => !x.onBehalfOf) ? undefined : acts[0]?.onBehalfOf,
  };
};

/** Its evidence as the case page reads it; a case that ended needs nothing more. */
const evidenceOf = (a: RequirementAnalysis, analysis: CaseAnalysis) => ({
  needs: a.evidence.needs,
  missing: analysis.ended ? [] : a.evidence.missing,
  stale: a.evidence.stale,
  superseded: a.evidence.superseded,
  accepts: a.evidence.accepts,
});

/** When it is due, in what words, whether it is overdue, and since when its deadline is paused. */
const deadlineOf = (a: RequirementAnalysis, state: CaseState, now: Date) => ({
  ...(a.dueAt ? { dueAt: a.dueAt.toISOString() } : {}),
  ...(a.dueOn ? { dueOn: a.dueOn } : {}),
  dueSentence: dueSentenceOf(a, state, now),
  overdue: a.overdue,
  ...pausedSinceOf(a),
});

/** Each Outcome as the decision form offers it; none on a task an operation completes (wave 7). */
const outcomesOf = (a: RequirementAnalysis) =>
  (a.spec.completedBy ? [] : a.spec.outcomes).map((o) => ({
    name: o.name,
    effect: o.effect,
    rationaleRequired: needsRationale(o.effect),
    ...(o.effect === "satisfies_with_condition" && o.condition
      ? { conditionHint: o.condition.text }
      : {}),
  }));

/** Each counted Decision a change affects, with the sentence of what changed. */
const reconfirmationsOf = (
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader: string | undefined,
) =>
  [...a.decisions.affected].flatMap(([decisionId, triggers]) => {
    const d = a.decisions.counted.find((x) => x.id === decisionId) as Decision;
    return triggers.map((t) => ({
      decision: decisionRef(d),
      trigger: triggerSentence(t, d, a, analysis, state, reader),
    }));
  });

/** The sentence its explanation says while no one of its Party is invited, which the case page links (2). */
const noOneInvitedOf = (a: RequirementAnalysis, state: CaseState) => {
  const uninvited = uninvitedPartyOf(a, state);
  return uninvited
    ? {
        noOneInvited: {
          partyRecordId: uninvited.recordId,
          sentence: noOneInvitedSentence(uninvited.name),
        },
      }
    : {};
};

/** Who waived it, or added or removed it by command, and when. */
const provenanceOf = (a: RequirementAnalysis) => {
  // A Condition's Requirements say who set them in `whyRequired`; they were not added by command.
  const changedBy = a.removedBy ?? (a.origin === "added" ? a.addedBy : undefined);
  return {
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
  };
};

export function render(
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  actor?: Actor,
  reader?: string,
): Evaluation {
  const actions = actor ? actionsFor(analysis, state, actor, now) : [];
  const requirements: RequirementEvaluation[] = analysis.order.map((id) => {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    const satisfying = satisfyingDecisions(a.decisions);
    const active = isActive(a) && !analysis.ended;
    const who = whoOf(a, active, analysis, state, reader);
    const claimedBy = claimantOf(a, analysis);
    const { mayAct, onBehalfOf } = readerActs(actions, id, who.waitingOn, reader);
    const outcomes = outcomesOf(a);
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
      needsReconfirmation: reconfirmationsOf(a, analysis, state, reader),
      ...(a.decisions.veto ? { vetoedBy: decisionRef(a.decisions.veto) } : {}),
      ...(claimedBy ? { claimedBy } : {}),
      ...(active && isPending(a.status) ? noOneInvitedOf(a, state) : {}),
      ...provenanceOf(a),
      remaining: remaining(a),
      ...deadlineOf(a, state, now),
      ...(a.spec.completedBy ? { completedBy: a.spec.completedBy } : {}),
      ...who,
      ...optional(
        "whoDecides",
        active ? whoDecides(a, who.eligible, state, reader, onBehalfOf) : null,
      ),
      evidence: evidenceOf(a, analysis),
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
    ...(analysis.ended ? {} : { whereItStands: whereItStands(analysis, state, now, reader) }),
    ...headline(analysis, state, reader),
    actions,
  };
}

/** A requirement's conditions with the line above them, which is absent with none. */
export function withSummary(checklist: ChecklistLine[]) {
  const summary = checklistSummary(checklist);
  return { checklist, ...(summary ? { checklistSummary: summary } : {}) };
}
