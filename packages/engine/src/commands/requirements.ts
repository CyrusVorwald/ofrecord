import { normalizeRequirement } from "../definition.ts";
import { askedOf, permissions } from "../evaluate/actions.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Change } from "../state.ts";
import { verifyRequirement } from "../verify.ts";
import {
  type Applied,
  actorName,
  type CommandInput,
  type Context,
  countedDecisionIds,
  type Handler,
  isRefusal,
  requirementOf,
  withChanges,
} from "./context.ts";

type Input<C extends CommandInput["command"]> = Extract<CommandInput, { command: C }>;

const route = (ctx: Context, verb: string) =>
  ctx.actor.permissions.includes(permissions.route)
    ? null
    : refusals.permission(actorName(ctx.state, ctx.actor.id), verb);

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
  apply(ctx): Applied {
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
      state: withChanges(ctx.state, [change]),
      authority: "route",
      requirementId: id,
      changes: [change],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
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
  apply(ctx): Applied {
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
      state: withChanges(ctx.state, [change]),
      authority: "route",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: a ? countedDecisionIds(a, ctx.state) : [],
      reopenedRequirementIds: [],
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
    if (a.status === "blocked") {
      return refusals.waiveBlocked(a.spec.name, [
        ...a.blockedByRequirements.map((id) => ctx.analysis.requirements.get(id)?.spec.name ?? id),
        ...a.blockedByMilestones.map(
          (id) => `the ${ctx.analysis.normalized.milestones.get(id)?.name ?? id} milestone`,
        ),
        ...a.pendingReturns.map(
          (r) => ctx.analysis.requirements.get(r.requirementId)?.spec.name ?? r.requirementId,
        ),
      ]);
    }
    if (a.status !== "open" && a.status !== "needs_reconfirmation") {
      return refusals.notWorkable(a.spec.name, "waived", statusPhrase[a.status] ?? a.status);
    }
    if (empty(ctx.input.reason)) return refusals.reasonRequired("waive", a.spec.name);
    return null;
  },
  apply(ctx): Applied {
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
      state: withChanges(ctx.state, [change]),
      authority: "waive",
      requirementId: ctx.input.requirementId,
      changes: [change],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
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
    if (a.status !== "satisfied" && a.status !== "waived") {
      return refusals.notWorkable(a.spec.name, "reopened", statusPhrase[a.status] ?? a.status);
    }
    if (empty(ctx.input.reason)) return refusals.reasonRequired("reopen", a.spec.name);
    return null;
  },
  apply(ctx): Applied {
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
    if (
      !a.applies ||
      (a.status !== "open" && a.status !== "blocked" && a.status !== "needs_reconfirmation")
    ) {
      return refusals.notWorkable(a.spec.name, "reassigned", statusPhrase[a.status] ?? a.status);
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
  apply(ctx): Applied {
    return {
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
      changes: [],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
      reassignment: { actorIds: ctx.input.actorIds },
    };
  },
};

export { normalizeRequirement };
