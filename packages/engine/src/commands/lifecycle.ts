import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { normalize } from "../definition.ts";
import { permissions } from "../evaluate/actions.ts";
import type { CaseAnalysis } from "../evaluate/requirements.ts";
import { refusals } from "../refusals.ts";
import type { Change } from "../state.ts";
import {
  type Applied,
  actorName,
  type CommandInput,
  type Context,
  countedDecisionIds,
  type Handler,
  withChanges,
} from "./context.ts";

type Input<C extends CommandInput["command"]> = Extract<CommandInput, { command: C }>;

const route = (ctx: Context, verb: string) =>
  ctx.actor.permissions.includes(permissions.route)
    ? null
    : refusals.permission(actorName(ctx.state, ctx.actor.id), verb);

export const closeCase: Handler<Input<"close-case">> = {
  check(ctx) {
    const denied = route(ctx, "close this case");
    if (denied) return denied;
    if (!ctx.input.reason?.trim()) return refusals.reasonRequired("close", "this case");
    const added = [...ctx.analysis.requirements.values()].filter(
      (a) =>
        a.origin === "added" &&
        a.present &&
        a.applies &&
        !["satisfied", "waived"].includes(a.status),
    );
    if (added.length) return refusals.closeBlocked(added.map((a) => a.spec.name));
    return null;
  },
  apply(ctx): Applied {
    const change: Change = {
      kind: "ended",
      state: "closed",
      reason: ctx.input.reason,
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "route",
      changes: [change],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
      reason: ctx.input.reason,
    };
  },
};

/** A stable text form: keys sorted, applicability tests sorted by attribute. */
function canonical(value: unknown): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, sortKeys(x)]),
      );
    }
    return v;
  };
  return JSON.stringify(sortKeys(value));
}

const canonicalApplicability = (r: Requirement): string =>
  canonical(
    r.appliesWhen
      ? { all: [...r.appliesWhen.all].sort((a, b) => a.attribute.localeCompare(b.attribute)) }
      : null,
  );

/**
 * Whether `next` asks more of a Requirement than `prior`: a tighter satisfaction rule, a new or
 * larger document or evidence requirement, or a changed applicability (docs/process-definition.md, Versioning).
 */
export function tightened(prior: Requirement, next: Requirement): boolean {
  const rank = (r: Requirement): number =>
    "all" in r.satisfiedBy
      ? Number.MAX_SAFE_INTEGER
      : "atLeast" in r.satisfiedBy
        ? r.satisfiedBy.atLeast
        : 1;
  if (rank(next) > rank(prior)) return true;
  const docs = (r: Requirement) =>
    new Map((r.requires?.documents ?? []).map((d) => [`${d.type}::${d.role ?? ""}`, d.min ?? 1]));
  const before = docs(prior);
  for (const [key, min] of docs(next)) if (min > (before.get(key) ?? 0)) return true;
  if ((next.requires?.evidence?.min ?? 0) > (prior.requires?.evidence?.min ?? 0)) return true;
  return canonicalApplicability(prior) !== canonicalApplicability(next);
}

/** The difference between the running version and a newer one (docs/process-definition.md, Versioning). */
export function migrationPlan(
  state: { definition: ProcessDefinition; changes: Change[] },
  analysis: CaseAnalysis,
  definition: ProcessDefinition,
) {
  const prior = normalize(state.definition);
  const next = normalize(definition);
  const commandRemoved = new Set(
    state.changes.flatMap((c) => (c.kind === "removed" && !c.byMigration ? [c.requirementId] : [])),
  );
  const added: string[] = [];
  const notReAdded: string[] = [];
  for (const r of next.requirements.values()) {
    if (r.discretionary) continue;
    const existing = analysis.requirements.get(r.id);
    if (existing?.present) continue;
    if (commandRemoved.has(r.id)) notReAdded.push(r.id);
    else if (!prior.requirements.has(r.id) || !existing) added.push(r.id);
  }
  const removed: string[] = [];
  const migrated: string[] = [];
  for (const a of analysis.requirements.values()) {
    if (!a.present || a.origin !== "definition") continue;
    const after = next.requirements.get(a.id);
    if (!after || after.discretionary) removed.push(a.id);
    else if (tightened(a.spec, after)) migrated.push(a.id);
  }
  return { added, removed, migrated, notReAdded };
}

export const migrateCase: Handler<Input<"migrate-case">> = {
  check(ctx) {
    return route(ctx, "migrate this case");
  },
  apply(ctx): Applied {
    const plan = migrationPlan(ctx.state, ctx.analysis, ctx.input.definition);
    const base = {
      by: ctx.actor.id,
      sequence: ctx.sequence,
      at: ctx.now,
      byMigration: true as const,
    };
    const snapshot = (id: string): Requirement | undefined => {
      const spec = ctx.analysis.requirements.get(id)?.spec;
      if (!spec) return undefined;
      const {
        stageId: _s,
        requirementDependencies: _r,
        milestoneDependencies: _m,
        impact: _i,
        ...rest
      } = spec;
      return rest;
    };
    const changes: Change[] = [
      ...plan.added.map((requirementId): Change => ({ kind: "added", requirementId, ...base })),
      ...plan.removed.map((requirementId): Change => {
        const spec = snapshot(requirementId);
        return { kind: "removed", requirementId, ...(spec ? { spec } : {}), ...base };
      }),
      ...(plan.migrated.length
        ? [{ kind: "migrated", requirementIds: plan.migrated, ...base } satisfies Change]
        : []),
    ];
    const supersededDecisionIds = plan.removed.flatMap((id) => {
      const a = ctx.analysis.requirements.get(id);
      return a ? countedDecisionIds(a, ctx.state) : [];
    });
    return {
      state: {
        ...withChanges(ctx.state, changes),
        definition: ctx.input.definition,
        lastSequence: ctx.sequence,
      },
      authority: "route",
      changes,
      supersededDecisionIds,
      reopenedRequirementIds: [],
      migration: plan,
    };
  },
};
