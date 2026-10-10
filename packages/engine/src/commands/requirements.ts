import {
  claimRefusal,
  eligibleOf,
  mayPlan,
  overrideRefusal,
  permissions,
  reassignAuthority,
  reassignRefusal,
  releaseRefusal,
  removeRefusal,
  waiveRefusal,
} from "../evaluate/actions.ts";
import { actorName, requirementName } from "../evaluate/names.ts";
import type { RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change } from "../state.ts";
import { isReopenable } from "../status.ts";
import { byCodeUnit } from "../text.ts";
import { verifyRequirement } from "../verify.ts";
import {
  countedDecisionIds,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  stamp,
  withChanges,
} from "./context.ts";

export const addRequirement: Handler<Input<"add-requirement">> = {
  check(ctx) {
    const id = ctx.input.requirement?.id ?? ctx.input.requirementId;
    if (!id) return refusals.requirementUnnamed();
    const name =
      ctx.input.requirement?.name ?? ctx.analysis.normalized.requirements.get(id)?.name ?? id;
    // A `plannableBy` Role adds the definition's Requirement by id, never one written inline.
    const permitted = ctx.input.requirement
      ? ctx.actor.permissions.includes(permissions.route)
      : mayPlan(ctx.state, ctx.actor, id);
    if (!permitted)
      return refusals.permission(actorName(ctx.state.names.actors, ctx.actor.id), `add ${name}`);
    const existing = ctx.analysis.requirements.get(id);
    if (existing?.present) return refusals.alreadyPresent(existing.spec.name);
    if (ctx.input.requirement) {
      const report = verifyRequirement(
        ctx.input.requirement,
        ctx.state.definition,
        ctx.input.references,
      );
      if (report.blocking) {
        return refusals.invalidRequirement(
          report.findings.filter((f) => f.level === "blocking").map((f) => f.message),
        );
      }
    } else {
      const defined = ctx.analysis.normalized.requirements.get(id);
      if (!defined?.discretionary && !existing) return refusals.notDiscretionary(id);
    }
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("add", name);
    return null;
  },
  apply(ctx) {
    const id = (ctx.input.requirement?.id ?? ctx.input.requirementId) as string;
    const change: Change = {
      kind: "added",
      requirementId: id,
      ...(ctx.input.requirement ? { spec: ctx.input.requirement } : {}),
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "route",
      requirementId: id,
      changes: [change],
      reason: ctx.input.reason,
    };
  },
};

export const removeRequirement: Handler<Input<"remove-requirement">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    const refused = removeRefusal(a, ctx.analysis);
    if (refused) return refused;
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("remove", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const change: Change = {
      kind: "removed",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "route",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: countedDecisionIds(a, ctx.state),
      reason: ctx.input.reason,
      enforcement: a.spec.enforcement,
    };
  },
};

export const waiveRequirement: Handler<Input<"waive-requirement">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    const refused = waiveRefusal(a, ctx.analysis);
    if (refused) return refused;
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("waive", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const change: Change = {
      kind: "waived",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "waive",
      requirementId: ctx.input.requirementId,
      changes: [change],
      reason: ctx.input.reason,
      enforcement: a.spec.enforcement,
    };
  },
};

export const reopenRequirement: Handler<Input<"reopen-requirement">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if (!isReopenable(a.status)) {
      return refusals.notOpen(a.spec.name, "reopened", statusPhrase[a.status]);
    }
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("reopen", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const change: Change = {
      kind: "reopened",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: {
        ...withChanges(ctx.state, [change]),
        openedAt: { ...ctx.state.openedAt, [ctx.input.requirementId]: ctx.now },
      },
      authority: "route",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: countedDecisionIds(a, ctx.state),
      reason: ctx.input.reason,
    };
  },
};

/** `override-veto` (2): supersedes the veto in force, with a reason (docs/case-model.md, Commands). */
export const overrideVeto: Handler<Input<"override-veto">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    return (
      overrideRefusal(a, ctx.actor, ctx.state) ??
      (ctx.input.reason.trim()
        ? null
        : refusals.reasonRequired("override the veto on", a.spec.name))
    );
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const veto = a.decisions.veto?.id as string;
    const change: Change = {
      kind: "overridden",
      requirementId: a.id,
      decisionId: veto,
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "override",
      requirementId: a.id,
      changes: [change],
      supersededDecisionIds: [veto],
      reason: ctx.input.reason,
      enforcement: a.spec.enforcement,
    };
  },
};

export const reassign: Handler<Input<"reassign">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if ("claim" in ctx.input)
      return ctx.input.claim === "take"
        ? claimRefusal(a, ctx.actor, ctx.state, ctx.analysis)
        : releaseRefusal(a, ctx.actor, ctx.state);
    const refused = reassignRefusal(a, ctx.actor, ctx.state);
    if (refused) return refused;
    if (ctx.input.actorIds !== null && ctx.input.actorIds.length === 0) {
      return refusals.reassignNoOne(a.spec.name);
    }
    for (const id of ctx.input.actorIds ?? []) {
      const name = actorName(ctx.state.names.actors, id);
      if (!eligibleOf(a, ctx.state).includes(id)) {
        return refusals.reassignNotEligible(name, a.spec.name);
      }
      const other = a.barred.get(id);
      if (other)
        return refusals.reassignBarred(name, a.spec.name, requirementName(ctx.analysis, other));
    }
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const { input } = ctx;
    // The Actors it names, the claimer, or, given back, the policy's (null).
    const named = "actorIds" in input ? input.actorIds && [...new Set(input.actorIds)] : null;
    const actorIds = "claim" in input && input.claim === "take" ? [ctx.actor.id] : named;
    // A reassignment to the people already asked changes nothing.
    const asked = (ids: string[] | null) => ids && [...ids].sort(byCodeUnit).join(" ");
    const changed = asked(actorIds) !== asked(a.reassignment?.actorIds ?? null);
    // A claim rests on being in the pool, whatever the Requirement lets assignees do.
    const claimed = "claim" in input;
    const entry = { requirementId: a.id, actorIds, claimed, sequence: ctx.sequence, at: ctx.now };
    return {
      state: changed
        ? {
            ...ctx.state,
            reassignments: [...ctx.state.reassignments, entry],
            lastSequence: ctx.sequence,
          }
        : ctx.state,
      authority: claimed ? "eligibility" : reassignAuthority(ctx.actor),
      requirementId: a.id,
      reassignment: { actorIds },
      changed,
    };
  },
};
