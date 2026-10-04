import type { ProcessDefinition, Requirement, Stage } from "@ofrecord/schemas";
import { slugOf } from "@ofrecord/schemas/slug";

type Definition = ProcessDefinition;
const required = new Set(["id", "name", "kind", "satisfiedBy", "assignment"]);

/** An optional value emptied by an edit is no value: "", false, [], or an object of empties. */
function pruned(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? value : undefined;
  if (value && typeof value === "object") {
    const kept = Object.entries(value).flatMap(([k, v]) => {
      const p = pruned(v);
      return p === undefined ? [] : [[k, p]];
    });
    return kept.length ? Object.fromEntries(kept) : undefined;
  }
  return value === "" || value === false ? undefined : value;
}

/** `object` with `patch` over it, each optional field the patch empties deleted, the rest untouched. */
function patched<T extends object>(object: T, patch: Partial<T>): T {
  const out: Record<string, unknown> = { ...object, ...patch };
  for (const key of Object.keys(patch)) {
    const value = required.has(key) ? out[key] : pruned(out[key]);
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out as T;
}

/**
 * An id for a new part, from its name, unique across requirements, stages, and milestones, which
 * `dependsOn` names in one namespace; never shown, and never changed by a rename.
 */
export function mintId(
  def: Definition,
  name: string,
  fallback: "requirement" | "stage" | "milestone" = "requirement",
): string {
  const taken = new Set(
    [...def.requirements, ...(def.stages ?? []), ...def.milestones].map((p) => p.id),
  );
  // The slugger opens a name that starts with no letter with "project".
  const base = /^\s*project/i.test(name)
    ? slugOf(name)
    : slugOf(name).replace(/^project/, fallback);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Adds an empty review with the id `id`, in a stage or none, for its card to fill. */
export function addRequirement(def: Definition, id: string, stageId: string | null): Definition {
  const added: Definition = {
    ...def,
    requirements: [
      ...def.requirements,
      { id, name: "", kind: "review", satisfiedBy: { any: true }, assignment: { role: "" } },
    ],
  };
  return stageId ? setStageOf(added, id, stageId) : added;
}

export const updateRequirement = (
  def: Definition,
  id: string,
  patch: Partial<Requirement>,
): Definition => ({
  ...def,
  requirements: def.requirements.map((r) => (r.id === id ? patched(r, patch) : r)),
});

/**
 * Removes a requirement and every reference to it: from the stages, the milestones, each
 * `dependsOn` and `distinctFrom`, each outcome's `returns`, and the impact policy.
 */
export function removeRequirement(def: Definition, id: string): Definition {
  const drop = (ids: string[] | undefined) => ids?.filter((x) => x !== id);
  const names = (ids: string[] | undefined) => ids?.includes(id);
  const out: Definition = {
    ...def,
    requirements: def.requirements.flatMap((r) => {
      if (r.id === id) return [];
      const returns = r.outcomes?.some((o) => names(o.returns));
      if (!names(r.dependsOn) && !names(r.distinctFrom) && !returns) return [r];
      return [
        patched(r, {
          ...(names(r.dependsOn) ? { dependsOn: drop(r.dependsOn) } : {}),
          ...(names(r.distinctFrom) ? { distinctFrom: drop(r.distinctFrom) } : {}),
          ...(returns
            ? {
                outcomes: r.outcomes?.map((o) =>
                  names(o.returns) ? patched(o, { returns: drop(o.returns) }) : o,
                ),
              }
            : {}),
        }),
      ];
    }),
    milestones: def.milestones.map((m) =>
      names(m.requires) ? { ...m, requires: drop(m.requires) ?? [] } : m,
    ),
  };
  if (def.stages)
    out.stages = def.stages.map((s) =>
      names(s.requirements) ? { ...s, requirements: drop(s.requirements) ?? [] } : s,
    );
  const perRequirement = def.impact?.perRequirement;
  if (def.impact && perRequirement && id in perRequirement) {
    const { [id]: _gone, ...rest } = perRequirement;
    return patched(out, { impact: { ...def.impact, perRequirement: rest } });
  }
  return out;
}

/** The stage that holds a requirement, the first when the report finds it in more than one. */
export const stageOf = (def: Definition, id: string): Stage | undefined =>
  def.stages?.find((s) => s.requirements.includes(id));

/** Puts a requirement in one stage, or none, where definition order places it among the others. */
export function setStageOf(def: Definition, id: string, stageId: string | null): Definition {
  if (!def.stages) return def;
  const order = new Map(def.requirements.map((r, i) => [r.id, i]));
  const rank = (x: string) => order.get(x) ?? order.size;
  return {
    ...def,
    stages: def.stages.map((s) => {
      const rest = s.requirements.filter((x) => x !== id);
      if (s.id === stageId)
        return { ...s, requirements: [...rest, id].sort((a, b) => rank(a) - rank(b)) };
      return rest.length === s.requirements.length ? s : { ...s, requirements: rest };
    }),
  };
}

export const setDescription = (def: Definition, description: string) =>
  patched(def, { description });

export const setIntake = (def: Definition, intake: string): Definition => ({ ...def, intake });

/**
 * The requirements with no stage, when there are any or no stages at all, then each stage's; within
 * a group, a requirement in the tier after the latest of what it waits for in that group, directly
 * or through a milestone, ties in definition order.
 */
export function stackOf(def: Definition): { stage: Stage | null; tiers: string[][] }[] {
  const stages = def.stages ?? [];
  const groupOf = (id: string) => stageOf(def, id)?.id ?? null;
  const byId = new Map(def.requirements.map((r) => [r.id, r]));
  const milestones = new Map(def.milestones.map((m) => [m.id, m.requires]));
  // A milestone is waited for through what it requires.
  const waitsFor = (id: string) =>
    (byId.get(id)?.dependsOn ?? []).flatMap((dep) => milestones.get(dep) ?? [dep]);
  const tiers = new Map<string, number>();
  // `seen` less `tiers` is the path being followed, which a cycle stops at.
  const tierOf = (id: string, seen = new Set<string>()): number => {
    const known = tiers.get(id);
    if (known !== undefined) return known;
    seen.add(id);
    const group = groupOf(id);
    const after = waitsFor(id)
      .filter(
        (dep) => byId.has(dep) && (tiers.has(dep) || !seen.has(dep)) && groupOf(dep) === group,
      )
      .map((dep) => tierOf(dep, seen) + 1);
    const tier = Math.max(0, ...after);
    tiers.set(id, tier);
    return tier;
  };
  const group = (stage: Stage | null) => {
    const out: string[][] = [];
    for (const r of def.requirements) {
      if (groupOf(r.id) !== (stage?.id ?? null)) continue;
      const tier = tierOf(r.id);
      out[tier] = [...(out[tier] ?? []), r.id];
    }
    return { stage, tiers: out.filter(Boolean) };
  };
  const loose = group(null);
  return [...(loose.tiers.length || !stages.length ? [loose] : []), ...stages.map(group)];
}

/**
 * Swaps a requirement with the one beside it in its tier, before it (-1) or after it (1), in
 * definition order, the case page's order; `def` itself when there is none.
 */
export function moveRequirement(def: Definition, id: string, delta: -1 | 1): Definition {
  const tier = stackOf(def)
    .flatMap((g) => g.tiers)
    .find((t) => t.includes(id));
  const other = tier?.[tier.indexOf(id) + delta];
  const at = (x: string | undefined) => def.requirements.findIndex((r) => r.id === x);
  const [i, j] = [at(id), at(other)];
  if (j < 0) return def;
  const requirements = [...def.requirements];
  [requirements[i], requirements[j]] = [
    requirements[j] as Requirement,
    requirements[i] as Requirement,
  ];
  return { ...def, requirements };
}

/** Decisions needed as the editor offers them: 1 for any, n for at least n, "all" for everyone. */
export const decisionsOf = ({ satisfiedBy }: Requirement): string =>
  "atLeast" in satisfiedBy ? String(satisfiedBy.atLeast) : "all" in satisfiedBy ? "all" : "1";

export const satisfactionOf = (decisions: string): Requirement["satisfiedBy"] =>
  decisions === "all"
    ? { all: true }
    : decisions === "1"
      ? { any: true }
      : { atLeast: Number(decisions) };

/** The same definition, whatever order its keys were written in. */
export function sameDefinition(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) =>
      sameDefinition((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}
