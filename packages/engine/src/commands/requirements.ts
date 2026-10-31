import type { Refusal } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { DAY_MS } from "../dates.ts";
import {
  asideOthers,
  asideRefusal,
  claimRefusal,
  mayPlan,
  overrideRefusal,
  permissions,
  reassignAuthority,
  reassignBarredRefusal,
  reassignRefusal,
  releaseRefusal,
  removeRefusal,
  separationBypass,
  waiveRefusal,
} from "../evaluate/actions.ts";
import { waitingOn } from "../evaluate/explain.ts";
import { actorName } from "../evaluate/names.ts";
import type { RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Actor, Change } from "../state.ts";
import { isPending, isReopenable, noOneCanAct } from "../status.ts";
import { verifyRequirement } from "../verify.ts";
import {
  type Applied,
  type Context,
  countedDecisionIds,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  stamp,
  withChanges,
} from "./context.ts";

/** A day, the least time between two reminders about one Requirement (Ramp's Remind). */
const REMIND_EVERY_MS = DAY_MS;

const manages = (actor: Actor) => actor.permissions.includes(permissions.manageAssignments);

/** The people and pools a remind tells: each once, in code-unit order, never the person reminding. */
const remindedBy = (ctx: Context<Input<"remind">>) => ({
  actorIds: [...new Set(ctx.input.asking.actorIds)]
    .filter((id) => id !== ctx.actor.id)
    .sort(byCodeUnit),
  roles: [...new Set(ctx.input.asking.roles)].sort(byCodeUnit),
});

/**
 * `remind` (wave 7, CL-3): tells the people a Requirement waits on that it still does, recorded on
 * the Case. Only while it is pending and waits on someone; by whoever started the case (the state's
 * submitter) or someone who manages assignments; never telling the person reminding; once a day,
 * apart from the scheduled reminders and their cap (DECISIONS.md). It changes no status and no
 * deadline.
 */
export const remind: Handler<Input<"remind">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    const name = a.spec.name;
    if (!isPending(a.status)) return refusals.notOpen(name, "reminded", statusPhrase[a.status]);
    if (ctx.state.submitterId !== ctx.actor.id && !manages(ctx.actor))
      return refusals.remindNotAllowed(actorName(ctx.state.names.actors, ctx.actor.id), name);
    if (noOneCanAct({ status: a.status, waitingOn: waitingOn(a) }))
      return refusals.remindNoOne(name);
    if (ctx.input.onlyYou) return refusals.remindOnlyYou(name);
    const { actorIds, roles } = remindedBy(ctx);
    const [unreached] = ctx.input.unreached;
    if (actorIds.length + roles.length === 0)
      return unreached
        ? refusals.remindUnreached(name, actorName(ctx.state.names.actors, unreached))
        : refusals.remindNoOne(name);
    const { lastRemindedAt } = ctx.input;
    if (lastRemindedAt && ctx.now.getTime() - lastRemindedAt.getTime() < REMIND_EVERY_MS)
      return refusals.remindTooSoon(name);
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    return {
      state: { ...ctx.state, lastSequence: ctx.sequence },
      // The basis the operation took: managing assignments, else reading the case one started.
      authority: manages(ctx.actor) ? "assignments.manage" : "project.read",
      requirementId: a.id,
      reminded: remindedBy(ctx),
    };
  },
};

/**
 * Whether the Actor may add Requirement `id`: one written inline with `project.route`, a task an
 * operation completes only as the System that raises it (wave 7); a definition's by `plannableBy`.
 */
const mayAdd = (ctx: Context<Input<"add-requirement">>, id: string): boolean => {
  const inline = ctx.input.requirement;
  if (!inline) return mayPlan(ctx.state, ctx.actor, id);
  if (inline.completedBy && ctx.actor.kind !== "system") return false;
  return ctx.actor.permissions.includes(permissions.route);
};

export const addRequirement: Handler<Input<"add-requirement">> = {
  check(ctx) {
    const id = ctx.input.requirement?.id ?? ctx.input.requirementId;
    if (!id) return refusals.requirementUnnamed();
    const name =
      ctx.input.requirement?.name ?? ctx.analysis.normalized.requirements.get(id)?.name ?? id;
    // A `plannableBy` Role adds the definition's Requirement by id, never one written inline.
    if (!mayAdd(ctx, id))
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
      if (!defined?.discretionary && !existing) return refusals.notDiscretionary(name);
    }
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("add", name);
    return null;
  },
  apply(ctx) {
    const id = (ctx.input.requirement?.id ?? ctx.input.requirementId) as string;
    // What verification warns of shows in the preview and the recorded difference (case-model.md).
    const notes = ctx.input.requirement
      ? verifyRequirement(ctx.input.requirement, ctx.state.definition, ctx.input.references)
          .findings.filter((f) => f.level === "warning")
          .map((f) => f.message)
      : [];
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
      ...(notes.length > 0 ? { notes } : {}),
    };
  },
};

type Reasoned = Input<
  "remove-requirement" | "waive-requirement" | "reopen-requirement" | "override-veto"
>;

/**
 * The check of a command on one Requirement that takes a reason: the Requirement is on the Case,
 * `refused` finds nothing against it, and a reason is given, which completes "A reason is required
 * to" with `verb`.
 */
function reasonedCheck(
  ctx: Context<Reasoned>,
  refused: (a: RequirementAnalysis) => Refusal | null,
  verb: string,
): Refusal | null {
  const a = requirementOf(ctx, ctx.input.requirementId);
  if (isRefusal(a)) return a;
  return (
    refused(a) ?? (ctx.input.reason.trim() ? null : refusals.reasonRequired(verb, a.spec.name))
  );
}

/** What such a command records: its change on the Requirement, with its reason, and `rest`. */
function reasonedApply(
  ctx: Context<Reasoned>,
  change: { kind: "removed" | "waived" | "reopened" } | { kind: "overridden"; decisionId: string },
  rest: Omit<Applied, "state" | "changes">,
): Applied {
  const { requirementId, reason } = ctx.input;
  const recorded = { ...change, requirementId, reason, ...stamp(ctx) } as Change;
  return {
    state: withChanges(ctx.state, [recorded]),
    requirementId,
    changes: [recorded],
    reason,
    ...rest,
  };
}

/** An Organization owner's act past separation of duties, which the entry records (actions.ts). */
const bypassed = (ctx: Context<Reasoned>, a: RequirementAnalysis) => {
  const past = separationBypass(a, ctx.actor);
  return past ? { separationBypassed: past } : {};
};

const analysisOf = (ctx: Context<Reasoned>) =>
  ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;

export const removeRequirement: Handler<Input<"remove-requirement">> = {
  check: (ctx) =>
    reasonedCheck(ctx, (a) => removeRefusal(a, ctx.analysis, ctx.actor, ctx.state), "remove"),
  apply(ctx) {
    const a = analysisOf(ctx);
    return reasonedApply(
      ctx,
      { kind: "removed" },
      {
        authority: "route",
        supersededDecisionIds: countedDecisionIds(a, ctx.state),
        enforcement: a.spec.enforcement,
        ...bypassed(ctx, a),
      },
    );
  },
};

export const waiveRequirement: Handler<Input<"waive-requirement">> = {
  check: (ctx) =>
    reasonedCheck(ctx, (a) => waiveRefusal(a, ctx.analysis, ctx.actor, ctx.state), "waive"),
  apply: (ctx) =>
    reasonedApply(
      ctx,
      { kind: "waived" },
      {
        authority: "waive",
        enforcement: analysisOf(ctx).spec.enforcement,
        ...bypassed(ctx, analysisOf(ctx)),
      },
    ),
};

export const reopenRequirement: Handler<Input<"reopen-requirement">> = {
  check: (ctx) =>
    reasonedCheck(
      ctx,
      (a) =>
        isReopenable(a.status)
          ? null
          : refusals.notOpen(a.spec.name, "reopened", statusPhrase[a.status]),
      "reopen",
    ),
  apply(ctx) {
    const applied = reasonedApply(
      ctx,
      { kind: "reopened" },
      {
        authority: "route",
        supersededDecisionIds: countedDecisionIds(analysisOf(ctx), ctx.state),
      },
    );
    // Reopening resets the deadline of a Requirement that had opened; one waived before its
    // opening day (2) goes back to waiting for it.
    const id = ctx.input.requirementId;
    const openedAt = ctx.state.openedAt[id]
      ? { ...ctx.state.openedAt, [id]: ctx.now }
      : ctx.state.openedAt;
    return { ...applied, state: { ...applied.state, openedAt } };
  },
};

/** `override-veto` (2): supersedes the veto in force, with a reason (docs/case-model.md, Commands). */
export const overrideVeto: Handler<Input<"override-veto">> = {
  check: (ctx) =>
    reasonedCheck(
      ctx,
      (a) => overrideRefusal(a, ctx.actor, ctx.state, ctx.analysis),
      "override the veto on",
    ),
  apply(ctx) {
    const a = analysisOf(ctx);
    const veto = a.decisions.veto?.id as string;
    return reasonedApply(
      ctx,
      { kind: "overridden", decisionId: veto },
      {
        authority: "override",
        supersededDecisionIds: [veto],
        enforcement: a.spec.enforcement,
        ...bypassed(ctx, a),
      },
    );
  },
};

export const reassign: Handler<Input<"reassign">> = {
  check(ctx) {
    const a = requirementOf(ctx, ctx.input.requirementId);
    if (isRefusal(a)) return a;
    if ("claim" in ctx.input) {
      if (ctx.input.claim === "aside") return asideRefusal(a, ctx.actor, ctx.state, ctx.analysis);
      return ctx.input.claim === "take"
        ? claimRefusal(a, ctx.actor, ctx.state, ctx.analysis)
        : releaseRefusal(a, ctx.actor, ctx.state);
    }
    const refused = reassignRefusal(a, ctx.actor, ctx.state);
    if (refused) return refused;
    if (ctx.input.actorIds !== null && ctx.input.actorIds.length === 0)
      return refusals.reassignNoOne(a.spec.name);
    for (const id of ctx.input.actorIds ?? []) {
      const name = actorName(ctx.state.names.actors, id);
      if (!a.eligible.includes(id)) {
        return refusals.reassignNotEligible(name, a.spec.name);
      }
      const barred = reassignBarredRefusal(ctx.analysis, a, id, name);
      if (barred) return barred;
    }
    return null;
  },
  apply(ctx) {
    const a = ctx.analysis.requirements.get(ctx.input.requirementId) as RequirementAnalysis;
    const { input } = ctx;
    // The Actors it names, the claimer, or, given back, the policy's (null).
    const named = "actorIds" in input ? input.actorIds && [...new Set(input.actorIds)] : null;
    // Stepping aside asks the others it asks now, and no longer the caller (wave 7, outside O25).
    const claim = "claim" in input ? input.claim : undefined;
    const actorIds =
      claim === "take"
        ? [ctx.actor.id]
        : claim === "aside"
          ? (asideOthers(a, ctx.actor.id, ctx.state, ctx.analysis) ?? [])
          : named;
    // A reassignment to the people already asked changes nothing.
    const asked = (ids: string[] | null) => ids && [...ids].sort(byCodeUnit).join(" ");
    const changed = asked(actorIds) !== asked(a.reassignment?.actorIds ?? null);
    // A claim rests on being in the pool, whatever the Requirement lets assignees do.
    const byClaim = "claim" in input;
    // A step aside is no one's claim, so none of the others can give it back to the pool.
    const entry = {
      requirementId: a.id,
      actorIds,
      byClaim: byClaim && claim !== "aside",
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      state: changed
        ? {
            ...ctx.state,
            reassignments: [...ctx.state.reassignments, entry],
            lastSequence: ctx.sequence,
          }
        : ctx.state,
      authority: byClaim ? "eligibility" : reassignAuthority(ctx.actor),
      requirementId: a.id,
      reassignment: { actorIds },
      changed,
    };
  },
};
