import { askedOf, permissions } from "../evaluate/actions.ts";
import { actorName, waitsFor } from "../evaluate/names.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change } from "../state.ts";
import { isPending, isSettled, isWorkable } from "../status.ts";
import { verifyRequirement } from "../verify.ts";
import {
  countedDecisionIds,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  route,
  withChanges,
} from "./context.ts";

const empty = (s: string | undefined) => !s || s.trim() === "";

export const addRequirement: Handler<Input<"add-requirement">> = {
  check(ctx) {
    const denied = route(ctx, "add a requirement");
    if (denied) return denied;
    const id = ctx.input.requirement?.id ?? ctx.input.requirementId;
    if (!id) return refusals.nameTheRequirement();
    const existing = ctx.analysis.requirements.get(id);
    if (existing?.present) return refusals.alreadyPresent(existing.spec.name);
    if (ctx.input.requirement) {
      if (ctx.input.references) {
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
      }
    } else {
      const defined = ctx.analysis.normalized.requirements.get(id);
      if (!defined?.discretionary && !existing) return refusals.notDiscretionary(id);
    }
    if (empty(ctx.input.reason))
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
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      command: "add-requirement",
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
    const denied = route(ctx, "remove a requirement");
    if (denied) return denied;
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if (a.spec.enforcement !== "standard") return refusals.mandatoryRemoval(a.spec.name);
    if (empty(ctx.input.reason)) return refusals.reasonRequired("remove", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId);
    const change: Change = {
      kind: "removed",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      command: "remove-requirement",
      state: withChanges(ctx.state, [change]),
      authority: "route",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: a ? countedDecisionIds(a, ctx.state) : [],
      reason: ctx.input.reason,
      ...(a ? { enforcement: a.spec.enforcement } : {}),
    };
  },
};

export const waiveRequirement: Handler<Input<"waive-requirement">> = {
  check(ctx) {
    if (!ctx.actor.permissions.includes(permissions.waive)) {
      return refusals.permission(actorName(ctx.state, ctx.actor.id), "waive a requirement");
    }
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if (a.status === "blocked")
      return refusals.waiveBlocked(a.spec.name, waitsFor(ctx.analysis, a));
    if (!isPending(a.status)) {
      return refusals.notWorkable(a.spec.name, "waived", statusPhrase[a.status]);
    }
    if (empty(ctx.input.reason)) return refusals.reasonRequired("waive", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId);
    const change: Change = {
      kind: "waived",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      command: "waive-requirement",
      state: withChanges(ctx.state, [change]),
      authority: "waive",
      requirementId: ctx.input.requirementId,
      changes: [change],
      reason: ctx.input.reason,
      ...(a ? { enforcement: a.spec.enforcement } : {}),
    };
  },
};

export const reopenRequirement: Handler<Input<"reopen-requirement">> = {
  check(ctx) {
    const denied = route(ctx, "reopen a requirement");
    if (denied) return denied;
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if (!isSettled(a.status)) {
      return refusals.notWorkable(a.spec.name, "reopened", statusPhrase[a.status]);
    }
    if (empty(ctx.input.reason)) return refusals.reasonRequired("reopen", a.spec.name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId);
    const change: Change = {
      kind: "reopened",
      requirementId: ctx.input.requirementId,
      reason: ctx.input.reason,
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      command: "reopen-requirement",
      state: {
        ...withChanges(ctx.state, [change]),
        openedAt: { ...ctx.state.openedAt, [ctx.input.requirementId]: ctx.now },
      },
      authority: "route",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: a ? countedDecisionIds(a, ctx.state) : [],
      reopenedRequirementIds: [ctx.input.requirementId],
      reason: ctx.input.reason,
    };
  },
};

export const reassign: Handler<Input<"reassign">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    const name = actorName(ctx.state, ctx.actor.id);
    if (!a.applies || !isWorkable(a.status)) {
      return refusals.notWorkable(a.spec.name, "reassigned", statusPhrase[a.status]);
    }
    if ("all" in a.spec.satisfiedBy) return refusals.reassignAll(a.spec.name);
    if (ctx.input.actorIds !== null && ctx.input.actorIds.length === 0) {
      return refusals.reassignNoOne(a.spec.name);
    }
    const manages = ctx.actor.permissions.includes(permissions.manageAssignments);
    const assignee = a.spec.reassignableByAssignee && askedOf(a, ctx.state).includes(ctx.actor.id);
    if (!manages && !assignee) return refusals.reassignNotAllowed(name, a.spec.name);
    for (const id of ctx.input.actorIds ?? []) {
      if (!(ctx.state.eligibility[a.id] ?? []).includes(id)) {
        return refusals.reassignNotEligible(actorName(ctx.state, id), a.spec.name);
      }
    }
    return null;
  },
  apply(ctx) {
    return {
      command: "reassign",
      state: {
        ...ctx.state,
        reassignments: [
          ...ctx.state.reassignments,
          {
            requirementId: ctx.input.requirementId,
            actorIds: ctx.input.actorIds,
            sequence: ctx.sequence,
            at: ctx.now,
          },
        ],
        lastSequence: ctx.sequence,
      },
      authority: ctx.actor.permissions.includes(permissions.manageAssignments)
        ? "assignments.manage"
        : "assignee",
      requirementId: ctx.input.requirementId,
      reassignment: { actorIds: ctx.input.actorIds },
    };
  },
};
