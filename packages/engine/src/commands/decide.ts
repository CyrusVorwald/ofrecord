import { needsRationale } from "../definition.ts";
import { decideRefusal } from "../evaluate/actions.ts";
import { currentOf, latestReconfirm } from "../evaluate/decisions.ts";
import { waitsFor } from "../evaluate/names.ts";
import { policiesInForce } from "../evaluate/policies.ts";
import type { RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change, Decision } from "../state.ts";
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

/** The Policy versions in force today for what the Requirement cites; every Decision records them. */
const citedVersionIds = (ctx: Context, a: RequirementAnalysis): string[] =>
  policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).inForce.map((p) => p.versionId);

export const decide: Handler<Input<"decide">> = {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    // Delegation is Phase 2; until then no Decision is recorded for someone else.
    if (ctx.input.onBehalfOfActorId && ctx.input.onBehalfOfActorId !== ctx.actor.id) {
      return refusals.onBehalfNotAvailable();
    }
    if (!a.applies) return refusals.notWorkable(a.spec.name, "decided", statusPhrase[a.status]);
    if (a.status === "blocked") return refusals.blocked(a.spec.name, waitsFor(ctx.analysis, a));
    if (!isDecidable(a.status)) {
      return refusals.notWorkable(a.spec.name, "decided", statusPhrase[a.status]);
    }
    const eligibility = decideRefusal(a, ctx.actor, ctx.state, ctx.analysis);
    if (eligibility) return eligibility;
    const outcome = a.spec.outcomes.find((o) => o.name === ctx.input.outcome);
    if (!outcome) {
      return refusals.unknownOutcome(
        a.spec.name,
        ctx.input.outcome,
        a.spec.outcomes.map((o) => o.name),
      );
    }
    if (needsRationale(outcome.effect) && !ctx.input.rationale?.trim()) {
      return refusals.rationaleRequired(outcome.name, a.spec.name);
    }
    for (const id of ctx.input.evidenceIds ?? []) {
      if (!ctx.analysis.evidence.byId.has(id)) return refusals.evidenceUnknown(a.spec.name);
      if (ctx.analysis.evidence.superseded.has(id)) return refusals.evidenceReplaced(a.spec.name);
    }
    if (outcome.effect === "satisfies" && !a.evidence.complete) {
      return refusals.evidenceMissing(a.spec.name, outcome.name, a.evidence.missing);
    }
    const missing = policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).missing;
    if (missing[0]) return refusals.noPolicyVersion(missing[0], a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const outcome = a.spec.outcomes.find(
      (o) => o.name === ctx.input.outcome,
    ) as (typeof a.spec.outcomes)[number];
    const decision: Decision = {
      id: ctx.input.decisionId,
      sequence: ctx.sequence,
      at: ctx.now,
      kind: "decide",
      requirementId: a.id,
      actorId: ctx.actor.id,
      deciderId: ctx.actor.id,
      outcome: outcome.name,
      effect: outcome.effect,
      ...(ctx.input.rationale ? { rationale: ctx.input.rationale } : {}),
      evidenceIds: ctx.input.evidenceIds ?? [],
      policyVersionIds: citedVersionIds(ctx, a),
      ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      authority: "eligibility",
    };
    const changes: Change[] = [];
    const supersededDecisionIds: string[] = [];
    const reopened: string[] = [];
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
        reopened.push(id);
      }
    }
    return {
      command: "decide",
      state: {
        ...ctx.state,
        decisions: [...ctx.state.decisions, decision],
        changes: [...ctx.state.changes, ...changes],
        lastSequence: ctx.sequence,
      },
      authority: "eligibility",
      requirementId: a.id,
      decision,
      changes,
      supersededDecisionIds: [...new Set(supersededDecisionIds)],
      reopenedRequirementIds: reopened,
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
    if (a.status === "blocked") return refusals.blocked(a.spec.name, waitsFor(ctx.analysis, a));
    return decideRefusal(a, ctx.actor, ctx.state, ctx.analysis);
  },
  apply(ctx) {
    const original = ctx.state.decisions.find(
      (d) => d.id === ctx.input.reconfirmsDecisionId,
    ) as Decision;
    const a = ctx.analysis.requirements.get(original.requirementId) as RequirementAnalysis;
    // What was last affirmed: the latest reconfirmation's Evidence, else the original Decision's.
    const cited = (latestReconfirm(ctx.state, original.id) ?? original).evidenceIds;
    const decision: Decision = {
      id: ctx.input.decisionId,
      sequence: ctx.sequence,
      at: ctx.now,
      kind: "reconfirm",
      requirementId: a.id,
      actorId: ctx.actor.id,
      deciderId: ctx.actor.id,
      outcome: "Reconfirm",
      effect: "satisfies",
      evidenceIds: cited.map((id) => currentOf(id, ctx.analysis.evidence)),
      policyVersionIds: citedVersionIds(ctx, a),
      ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      authority: "eligibility",
      reconfirmsDecisionId: original.id,
    };
    return {
      command: "reconfirm",
      state: {
        ...ctx.state,
        decisions: [...ctx.state.decisions, decision],
        lastSequence: ctx.sequence,
      },
      authority: "eligibility",
      requirementId: a.id,
      decision,
    };
  },
};
