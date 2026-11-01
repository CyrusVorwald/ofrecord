import type { Refusal, Requirement } from "@ofrecord/schemas";
import { checkDecidedSentence } from "../check-sentences.ts";
import { isSatisfying, needsRationale } from "../definition.ts";
import { checkOutcome, decideRefusal, decisionAuthority } from "../evaluate/actions.ts";
import { conditionRequirements } from "../evaluate/conditions.ts";
import { currentOf } from "../evaluate/decisions.ts";
import { citableBy } from "../evaluate/evidence.ts";
import { actorName, requirementName, waitsFor } from "../evaluate/names.ts";
import { policiesInForce } from "../evaluate/policies.ts";
import { type RequirementAnalysis, requirementSpecOf } from "../evaluate/requirements.ts";
import { refusals } from "../refusals.ts";
import type { CaseState, Change, Decision } from "../state.ts";
import { isDecidable } from "../status.ts";
import {
  type Context,
  countedDecisionIds,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  stamp,
} from "./context.ts";

/** Why a Requirement takes no Decision now, whoever asks; `decide` and `reconfirm` both start here. */
function gate(ctx: Context, a: RequirementAnalysis, verb: string): Refusal | null {
  if (a.status === "blocked") return refusals.blocked(a.spec.name, verb, waitsFor(ctx.analysis, a));
  if (!isDecidable(a.status)) return refusals.notOpen(a.spec.name, verb, a.status);
  const missing = policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).missing[0];
  return missing ? refusals.noPolicyVersion(missing, a.spec.name, verb) : null;
}

/**
 * Why the Evidence a decision names cannot be cited: an item not on the Case or replaced, or, when
 * the caller names what it was shown, a current set that changed since.
 */
function citedRefusal(ctx: Context<Input<"decide">>, a: RequirementAnalysis): Refusal | null {
  const { byId, superseded } = ctx.analysis.evidence;
  const shown = ctx.input.shownEvidenceIds;
  const theirs = citableBy(ctx.actor, a.id);
  const current = ctx.state.evidence.filter((e) => !superseded.has(e.id) && theirs(e));
  if (shown && (shown.length !== current.length || current.some((e) => !shown.includes(e.id))))
    return refusals.evidenceReplaced(a.spec.name);
  for (const id of ctx.input.evidenceIds ?? []) {
    if (!byId.has(id)) return refusals.evidenceUnknown(a.spec.name);
    if (superseded.has(id)) return refusals.evidenceReplaced(a.spec.name);
  }
  return null;
}

/**
 * What the Check Actor may not decide (docs/assisted-submission.md, Deciding): any Outcome but the
 * first that satisfies, or a Decision that names no Check it rests on.
 */
function byCheckRefusal(ctx: Context<Input<"decide">>, a: RequirementAnalysis): Refusal | null {
  const { outcome, checks } = ctx.input;
  if (ctx.actor.kind !== "check" || (outcome === checkOutcome(a.spec) && checks?.length))
    return null;
  const name = actorName(ctx.state.names.actors, ctx.actor.id);
  return refusals.permission(name, `choose ${outcome} on ${a.spec.name}`);
}

/** The delegator a delegate decides for (2); naming oneself is as if absent. */
const behalfOf = (ctx: Context<Input<"decide"> | Input<"reconfirm">>): string | undefined =>
  ctx.input.onBehalfOf === ctx.actor.id ? undefined : ctx.input.onBehalfOf;

/**
 * What every Decision records: who made it and for whom, when, the Policy versions in force today
 * for what the Requirement cites, its deadline, and the authority it rests on.
 */
function recorded(
  ctx: Context<Input<"decide"> | Input<"reconfirm">>,
  a: RequirementAnalysis,
  byCheck: boolean,
) {
  const onBehalfOf = behalfOf(ctx);
  return {
    id: ctx.input.decisionId,
    sequence: ctx.sequence,
    at: ctx.now,
    requirementId: a.id,
    actorId: ctx.actor.id,
    deciderId: onBehalfOf ?? ctx.actor.id,
    policyVersionIds: policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).versions.map(
      (p) => p.versionId,
    ),
    ...(a.dueAt ? { dueAt: a.dueAt } : {}),
    authority: decisionAuthority(byCheck, onBehalfOf),
  };
}

type Outcome = RequirementAnalysis["spec"]["outcomes"][number];

/** The Condition an Outcome sets with `text`, or null: only one that satisfies with a condition, given words. */
function settingCondition(outcome: Outcome | undefined, text: string | undefined) {
  const words = text?.trim();
  return outcome?.effect === "satisfies_with_condition" && outcome.condition && words
    ? { condition: outcome.condition, text: words }
    : null;
}

/** The Condition a Decision sets (2; docs/process-definition.md, Conditions): its two Requirements, by the ordinary `added` change. */
function conditionChanges(
  ctx: Context<Input<"decide">>,
  decision: Decision,
  outcome: Outcome,
): Change[] {
  const set = settingCondition(outcome, ctx.input.conditionText);
  if (!set) return [];
  const { condition, text } = set;
  return conditionRequirements(ctx.state, decision.requirementId, condition, text).map((spec) => ({
    kind: "added",
    requirementId: spec.id,
    spec,
    origin: "condition",
    decisionId: decision.id,
    blocks: condition.blocks,
    ...stamp(ctx),
  }));
}

/**
 * The Requirements a decision choosing `outcome` on `requirementId` with `text` would set as its
 * Condition (2), none for an Outcome that sets none: the service resolves who they ask before the
 * command runs, as it does for a Requirement written inline.
 */
export function conditionRequirementsOf(
  state: CaseState,
  requirementId: string,
  outcome: string,
  text: string | undefined,
): Requirement[] {
  const o = requirementSpecOf(state)(requirementId)?.outcomes.find((x) => x.name === outcome);
  const set = settingCondition(o, text);
  return set ? conditionRequirements(state, requirementId, set.condition, set.text) : [];
}

/**
 * What `decide` refuses before it reads the Outcome: the Requirement unknown or removed, then who
 * may decide, before the Requirement's state, so a non-person hears that first, then the state.
 */
export function decideBlockedBy(ctx: Context<Input<"decide">>): Refusal | null {
  const a = requirementOf(ctx, ctx.input.requirementId);
  if (isRefusal(a)) return a;
  return (
    decideRefusal(a, ctx.actor, ctx.state, ctx.analysis, ctx.now, behalfOf(ctx)) ??
    byCheckRefusal(ctx, a) ??
    gate(ctx, a, "decided")
  );
}

export const decide: Handler<Input<"decide">> = {
  check(ctx) {
    const refused = decideBlockedBy(ctx);
    if (refused) return refused;
    const a = requirementOf(ctx, ctx.input.requirementId) as RequirementAnalysis;
    const outcome = a.spec.outcomes.find((o) => o.name === ctx.input.outcome);
    if (!outcome) {
      return refusals.unknownOutcome(
        a.spec.name,
        ctx.input.outcome,
        a.spec.outcomes.map((o) => o.name),
      );
    }
    // A vetoed Requirement takes no Decision until its override or reopen, so no Return names it.
    const returns = outcome.effect === "returns" ? outcome.returns : [];
    const vetoed = returns.find((id) => ctx.analysis.requirements.get(id)?.status === "vetoed");
    if (vetoed) return refusals.vetoed(requirementName(ctx.analysis, vetoed));
    if (needsRationale(outcome.effect) && !ctx.input.rationale?.trim())
      return refusals.rationaleRequired(outcome.name, a.spec.name);
    const sets = outcome.effect === "satisfies_with_condition";
    if (sets !== !!ctx.input.conditionText?.trim())
      return (sets ? refusals.conditionRequired : refusals.conditionUnexpected)(
        outcome.name,
        a.spec.name,
      );
    const cited = citedRefusal(ctx, a);
    if (cited) return cited;
    if (isSatisfying(outcome.effect) && !a.evidence.complete)
      return refusals.evidenceMissing(
        a.spec.name,
        outcome.name,
        a.evidence.missing,
        a.evidence.short,
      );
    return null;
  },
  apply(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId) as RequirementAnalysis;
    const outcome = a.spec.outcomes.find(
      (o) => o.name === ctx.input.outcome,
    ) as (typeof a.spec.outcomes)[number];
    // A Check's Decision rests on its Checks, which its authority and its reason name (A).
    const checks = ctx.actor.kind === "check" ? ctx.input.checks : undefined;
    const rationale = checks
      ? checkDecidedSentence({ requirement: a.spec.name, outcome: outcome.name, checks })
      : ctx.input.rationale;
    const decision: Decision = {
      ...recorded(ctx, a, checks !== undefined),
      kind: "decide",
      outcome: outcome.name,
      effect: outcome.effect,
      ...(rationale ? { rationale } : {}),
      evidenceIds: ctx.input.evidenceIds ?? [],
      ...(outcome.effect === "returns" && ctx.input.asks?.length ? { asks: ctx.input.asks } : {}),
    };
    const changes: Change[] = conditionChanges(ctx, decision, outcome);
    const supersededDecisionIds: string[] = [];
    if (outcome.effect === "returns") {
      // The returning Requirement stays open: its own earlier satisfying Decisions no longer count.
      supersededDecisionIds.push(...countedDecisionIds(a, ctx.state));
      for (const id of outcome.returns) {
        const target = ctx.analysis.requirements.get(id);
        if (!target?.present || !target.applies) continue;
        changes.push({
          kind: "returned",
          requirementId: id,
          byRequirementId: a.id,
          decisionId: decision.id,
          ...stamp(ctx),
        });
        supersededDecisionIds.push(...countedDecisionIds(target, ctx.state));
      }
    }
    return {
      state: {
        ...ctx.state,
        decisions: [...ctx.state.decisions, decision],
        changes: [...ctx.state.changes, ...changes],
        lastSequence: ctx.sequence,
      },
      authority: decision.authority,
      requirementId: a.id,
      decision,
      ...(checks ? { checks } : {}),
      changes,
      supersededDecisionIds: [...new Set(supersededDecisionIds)],
      rejects: outcome.effect === "rejects",
    };
  },
};

export const reconfirm: Handler<Input<"reconfirm">> = {
  check(ctx) {
    const original = ctx.state.decisions.find(
      (d) => d.id === ctx.input.reconfirmsDecisionId && d.kind === "decide",
    );
    if (!original) return refusals.unknownDecision();
    const a = requirementOf(ctx, original.requirementId);
    if (isRefusal(a)) return a;
    if (a.decisions.superseded.has(original.id)) return refusals.decisionSuperseded(a.spec.name);
    if (!a.decisions.affected.has(original.id)) return refusals.reconfirmNotNeeded(a.spec.name);
    // A Check never reconfirms (docs/assisted-submission.md, Deciding).
    const byCheck =
      ctx.actor.kind === "check"
        ? refusals.permission(
            actorName(ctx.state.names.actors, ctx.actor.id),
            `reconfirm ${a.spec.name}`,
          )
        : null;
    return (
      decideRefusal(a, ctx.actor, ctx.state, ctx.analysis, ctx.now, behalfOf(ctx)) ??
      byCheck ??
      gate(ctx, a, "reconfirmed")
    );
  },
  apply(ctx) {
    const original = ctx.state.decisions.find(
      (d) => d.id === ctx.input.reconfirmsDecisionId,
    ) as Decision;
    const a = ctx.analysis.requirements.get(original.requirementId) as RequirementAnalysis;
    const decision: Decision = {
      ...recorded(ctx, a, false),
      kind: "reconfirm",
      outcome: "Reconfirm",
      effect: "satisfies",
      evidenceIds: original.evidenceIds.map((id) => currentOf(id, ctx.analysis.evidence)),
      reconfirmsDecisionId: original.id,
    };
    return {
      state: {
        ...ctx.state,
        decisions: [...ctx.state.decisions, decision],
        lastSequence: ctx.sequence,
      },
      authority: decision.authority,
      requirementId: a.id,
      decision,
    };
  },
};
