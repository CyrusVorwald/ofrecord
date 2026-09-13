import type { Refusal } from "@ofrecord/schemas";
import { mayDecide, permissions } from "../evaluate/actions.ts";
import { currentOf } from "../evaluate/decisions.ts";
import { policiesInForce } from "../evaluate/policies.ts";
import type { RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change, Decision } from "../state.ts";
import {
  type Applied,
  actorName,
  type CommandInput,
  type Context,
  countedDecisionIds,
  type Handler,
  isRefusal,
  requirementOf,
  waitsFor,
} from "./context.ts";

type DecideInput = Extract<CommandInput, { command: "decide" }>;
type ReconfirmInput = Extract<CommandInput, { command: "reconfirm" }>;

const humanKinds = new Set(["member", "external_participant"]);

/** Eligibility, authority, and separation of duties, shared by decide and reconfirm (docs/case-model.md, Authority). */
export function eligibilityRefusal(ctx: Context, a: RequirementAnalysis): Refusal | null {
  const name = actorName(ctx.state, ctx.actor.id);
  if (!humanKinds.has(ctx.actor.kind) && (a.spec.kind === "review" || a.spec.kind === "approval")) {
    return refusals.notHuman(name, a.spec.name);
  }
  if (!ctx.actor.permissions.includes(permissions.complete)) {
    return refusals.permission(name, `decide ${a.spec.name}`);
  }
  if (!(ctx.state.eligibility[a.id] ?? []).includes(ctx.actor.id)) {
    const role = "role" in a.spec.assignment ? a.spec.assignment.role : undefined;
    return refusals.notEligible(name, a.spec.name, role);
  }
  const other = a.barred.get(ctx.actor.id);
  if (other) {
    const otherName = ctx.analysis.requirements.get(other)?.spec.name ?? other;
    return refusals.separationOfDuties(name, otherName, a.spec.name);
  }
  return mayDecide(a, ctx.actor, ctx.state) ? null : refusals.notEligible(name, a.spec.name);
}

export const decide: Handler<DecideInput> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    // Delegation is Phase 2; until then no Decision is recorded for someone else.
    if (ctx.input.onBehalfOfActorId && ctx.input.onBehalfOfActorId !== ctx.actor.id) {
      return refusals.onBehalfNotAvailable();
    }
    const phrase = statusPhrase[a.status] ?? a.status;
    if (!a.applies) return refusals.notWorkable(a.spec.name, "decided", phrase);
    if (a.status === "blocked") return refusals.blocked(a.spec.name, waitsFor(ctx, a));
    if (a.status !== "open" && a.status !== "needs_reconfirmation" && a.status !== "satisfied") {
      return refusals.notWorkable(a.spec.name, "decided", phrase);
    }
    const eligibility = eligibilityRefusal(ctx, a);
    if (eligibility) return eligibility;
    const outcome = a.spec.outcomes.find((o) => o.name === ctx.input.outcome);
    if (!outcome) {
      return refusals.unknownOutcome(
        a.spec.name,
        ctx.input.outcome,
        a.spec.outcomes.map((o) => o.name),
      );
    }
    if (outcome.effect !== "satisfies" && !ctx.input.rationale?.trim()) {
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
  apply(ctx): Applied {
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
      policyVersionIds: policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).inForce.map(
        (p) => p.versionId,
      ),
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
          by: ctx.actor.id,
          sequence: ctx.sequence,
          at: ctx.now,
        });
        supersededDecisionIds.push(...countedDecisionIds(target, ctx.state));
        reopened.push(id);
      }
    }
    return {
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
      ...(outcome.effect === "rejects" ? { rejects: true } : {}),
    };
  },
};

export const reconfirm: Handler<ReconfirmInput> = {
  check(ctx) {
    const original = ctx.state.decisions.find(
      (d) => d.id === ctx.input.reconfirmsDecisionId && d.kind === "decide",
    );
    if (!original) return refusals.unknownDecision();
    const a = requirementOf(ctx, original.requirementId);
    if (isRefusal(a)) return a;
    if (a.decisions.superseded.has(original.id)) return refusals.decisionSuperseded(a.spec.name);
    if (!a.decisions.affected.has(original.id)) return refusals.reconfirmNotNeeded(a.spec.name);
    if (a.status === "blocked") return refusals.blocked(a.spec.name, waitsFor(ctx, a));
    return eligibilityRefusal(ctx, a);
  },
  apply(ctx): Applied {
    const original = ctx.state.decisions.find(
      (d) => d.id === ctx.input.reconfirmsDecisionId,
    ) as Decision;
    const a = ctx.analysis.requirements.get(original.requirementId) as RequirementAnalysis;
    const cited = (
      ctx.state.decisions
        .filter((d) => d.kind === "reconfirm" && d.reconfirmsDecisionId === original.id)
        .sort((x, y) => y.sequence - x.sequence)[0] ?? original
    ).evidenceIds;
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
      policyVersionIds: policiesInForce(ctx.state, a.spec.cites ?? [], ctx.now).inForce.map(
        (p) => p.versionId,
      ),
      ...(a.dueAt ? { dueAt: a.dueAt } : {}),
      authority: "eligibility",
      reconfirmsDecisionId: original.id,
    };
    return {
      state: {
        ...ctx.state,
        decisions: [...ctx.state.decisions, decision],
        lastSequence: ctx.sequence,
      },
      authority: "eligibility",
      requirementId: a.id,
      decision,
      changes: [],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
    };
  },
};
