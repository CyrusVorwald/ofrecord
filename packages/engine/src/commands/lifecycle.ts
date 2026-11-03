import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { checkNotes } from "../checks.ts";
import { type NormalizedRequirement, normalize } from "../definition.ts";
import { openAdditions, openClosureConditions } from "../evaluate/actions.ts";
import { conditionHolds, provideOf } from "../evaluate/conditions.ts";
import { milestoneName, requirementName } from "../evaluate/names.ts";
import type { CaseAnalysis, RequirementAnalysis } from "../evaluate/requirements.ts";
import { refusals } from "../refusals.ts";
import type { Change } from "../state.ts";
import { canonical } from "../text.ts";
import {
  countedDecisionIds,
  type Handler,
  type Input,
  type Migration,
  stamp,
  withChanges,
  withFactChanges,
} from "./context.ts";

export const closeCase: Handler<Input<"close-case">> = {
  check(ctx) {
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("close", "this case");
    const added = openAdditions(ctx.analysis).map((a) => a.spec.name);
    const conditions = openClosureConditions(ctx.analysis);
    return added.length || conditions.length ? refusals.closeBlocked(added, conditions) : null;
  },
  apply(ctx) {
    const change: Change = {
      kind: "ended",
      state: "closed",
      reason: ctx.input.reason,
      ...stamp(ctx),
    };
    return {
      state: withChanges(ctx.state, [change]),
      authority: "route",
      changes: [change],
      reason: ctx.input.reason,
    };
  },
};

/**
 * Returns an ended Case to active (docs/case-model.md, Case lifecycle). The Attributes that changed
 * while it was ended are recorded as changed now, so the Decisions they affect follow the impact
 * policy; what ended with the Case takes its status again.
 */
export const reopenCase: Handler<Input<"reopen-case">> = {
  check(ctx) {
    if (!ctx.analysis.ended) return refusals.notEnded();
    if (!ctx.input.reason.trim()) return refusals.reasonRequired("reopen", "this case");
    return null;
  },
  apply(ctx) {
    const change: Change = { kind: "case_reopened", reason: ctx.input.reason, ...stamp(ctx) };
    const changed = ctx.input.changedAttributes;
    return {
      state: withFactChanges(ctx, withChanges(ctx.state, [change]), changed),
      authority: "route",
      changes: [change],
      reason: ctx.input.reason,
      ...(changed.length ? { changedAttributes: changed } : {}),
    };
  },
};

/**
 * What a requirement's applicability means: an `all`'s parts in any order are one, and of each table
 * it reads only what decides its result, so a renamed table or an edited reason changes nothing.
 */
const canonicalApplicability = (r: NormalizedRequirement): string =>
  canonical([
    r.appliesWhen && "all" in r.appliesWhen
      ? { all: r.appliesWhen.all.map((x) => canonical([x])).sort(byCodeUnit) }
      : (r.appliesWhen ?? null),
    r.tables
      .map((t) => ({
        id: t.id,
        inputs: t.inputs.map((i) => i.attribute),
        hit: t.hit ?? "unique",
        otherwise: t.output.otherwise ?? null,
        rules: t.rules.map(({ when, result }) => ({ when, result })),
      }))
      .sort((a, b) => byCodeUnit(a.id, b.id)),
  ]);

/**
 * Whether `next` asks more of a Requirement than `prior`: a tighter satisfaction rule, a new or
 * larger document or evidence requirement, a new Form, or a changed applicability, a table it reads
 * included (docs/process-definition.md, Versioning).
 */
export function tightened(prior: NormalizedRequirement, next: NormalizedRequirement): boolean {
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
  const forms = prior.requires?.forms ?? [];
  if (next.requires?.forms?.some((f) => !forms.includes(f))) return true;
  return canonicalApplicability(prior) !== canonicalApplicability(next);
}

/**
 * What a newer version does to a Requirement on the Case: removes it, tightens it, or neither. A
 * Condition's go with the Decision that set them, never with a version; one the case added from its
 * version is withdrawn with the version that drops it.
 */
function fateOf(
  a: RequirementAnalysis,
  after: NormalizedRequirement | undefined,
): "removed" | "migrated" | undefined {
  if (!a.present || a.origin === "condition") return undefined;
  if (a.origin === "added") return !a.addedBy?.spec && !after ? "removed" : undefined;
  if (!after || after.discretionary) return "removed";
  return tightened(a.spec, after) ? "migrated" : undefined;
}

/** The difference between the running version and a newer one (docs/process-definition.md, Versioning). */
function migrationPlan(
  state: { definition: ProcessDefinition; changes: Change[] },
  analysis: CaseAnalysis,
  definition: ProcessDefinition,
): Migration {
  const next = normalize(definition);
  const commandRemoved = new Set(
    state.changes.flatMap((c) => (c.kind === "removed" && !c.byMigration ? [c.requirementId] : [])),
  );
  const added: string[] = [];
  const notReAdded: string[] = [];
  for (const r of next.requirements.values()) {
    if (r.discretionary) continue;
    if (analysis.requirements.get(r.id)?.present) continue;
    if (commandRemoved.has(r.id)) notReAdded.push(r.id);
    else added.push(r.id);
  }
  const fates = [...analysis.requirements.values()].map((a) => ({
    id: a.id,
    fate: fateOf(a, next.requirements.get(a.id)),
  }));
  const which = (fate: string) => fates.filter((f) => f.fate === fate).map((f) => f.id);
  return { added, removed: which("removed"), migrated: which("migrated"), notReAdded };
}

export const migrateCase: Handler<Input<"migrate-case">> = {
  check(ctx) {
    // An open Condition keeps the Milestone it blocks (2).
    const next = normalize(ctx.input.definition).milestones;
    const held = [...ctx.analysis.requirements.values()].find((a) =>
      conditionHolds(a, (b) => "milestone" in b && !next.has(b.milestone)),
    )?.condition;
    if (!held) return null;
    return refusals.conditionBlocksMissing(
      milestoneName(ctx.analysis, (held.blocks as { milestone: string }).milestone),
      requirementName(ctx.analysis, provideOf(held.id)),
    );
  },
  apply(ctx) {
    const plan = migrationPlan(ctx.state, ctx.analysis, ctx.input.definition);
    const base = { ...stamp(ctx), byMigration: true as const };
    const changes: Change[] = [
      ...plan.added.map((requirementId): Change => ({ kind: "added", requirementId, ...base })),
      ...plan.removed.map((requirementId): Change => {
        // The Requirement as its version authored it, which the record keeps once it is gone.
        const spec = ctx.state.definition.requirements.find((r) => r.id === requirementId);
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
      migration: plan,
      notes: checkNotes(ctx.state.definition, ctx.input.definition),
      // A version that adds, removes, and tightens nothing moves the pointer and records no entry,
      // unless it changes the Milestones reached or the Stages active (`progressed`, run.ts).
      changed: plan.added.length + plan.removed.length + plan.migrated.length > 0,
    };
  },
};
