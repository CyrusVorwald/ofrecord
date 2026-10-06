import {
  permissions,
  reassignAuthority,
  reassignRefusal,
  removeRefusal,
  waiveRefusal,
} from "../evaluate/actions.ts";
import { actorName, requirementName } from "../evaluate/names.ts";
import type { RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change } from "../state.ts";
import { isSettled } from "../status.ts";
import { byCodeUnit } from "../text.ts";
import { verifyRequirement } from "../verify.ts";
import {
  countedDecisionIds,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  requirePermission,
  requireRoute,
  stamp,
  withChanges,
} from "./context.ts";

export const addRequirement: Handler<Input<"add-requirement">> = {
  check(ctx) {
    const denied = requireRoute(ctx, "add a requirement");
    if (denied) return denied;
    const id = ctx.input.requirement?.id ?? ctx.input.requirementId;
    if (!id) return refusals.requirementUnnamed();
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
    if (!ctx.input.reason.trim())
      return refusals.reasonRequired(
        "add",
        ctx.input.requirement?.name ?? ctx.analysis.normalized.requirements.get(id)?.name ?? id,
      );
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
    const denied = requireRoute(ctx, "remove a requirement");
    if (denied) return denied;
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
    const denied = requirePermission(ctx, permissions.waive, "waive a requirement");
    if (denied) return denied;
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
    const denied = requireRoute(ctx, "reopen a requirement");
    if (denied) return denied;
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if (!isSettled(a.status)) {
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

export const reassign: Handler<Input<"reassign">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    const refused = reassignRefusal(a, ctx.actor, ctx.state);
    if (refused) return refused;
    if (ctx.input.actorIds !== null && ctx.input.actorIds.length === 0) {
      return refusals.reassignNoOne(a.spec.name);
    }
    for (const id of ctx.input.actorIds ?? []) {
      const name = actorName(ctx.state.names.actors, id);
      if (!(ctx.state.eligibility[a.id] ?? []).includes(id)) {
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
    const actorIds = ctx.input.actorIds && [...new Set(ctx.input.actorIds)];
    // A reassignment to the people already asked changes nothing.
    const asked = (ids: string[] | null) => ids && [...ids].sort(byCodeUnit).join(" ");
    const changed = asked(actorIds) !== asked(a.reassignment?.actorIds ?? null);
    const entry = { requirementId: a.id, actorIds, sequence: ctx.sequence, at: ctx.now };
    return {
      state: changed
        ? {
            ...ctx.state,
            reassignments: [...ctx.state.reassignments, entry],
            lastSequence: ctx.sequence,
          }
        : ctx.state,
      authority: reassignAuthority(ctx.actor),
      requirementId: a.id,
      reassignment: { actorIds },
      changed,
    };
  },
};
