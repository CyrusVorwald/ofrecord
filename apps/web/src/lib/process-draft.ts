import type {
  comparisons,
  ProcessDefinition as Definition,
  ImpactPolicy,
  Literal,
  Milestone,
  Requirement,
  Stage,
  UnaryTest,
} from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { DEFINITION_ID_MAX, slugOf } from "@ofrecord/schemas/slug";
import { sameValue } from "./same-value";

/** Each part's fields an edit sets as given, deleted only when undefined; the rest are pruned. */
const requirementKeys = new Set(
  "id name kind satisfiedBy assignment appliesWhen deadlineFrom opensFrom escalation outcomes reassignableByAssignee".split(
    " ",
  ),
);
const partKeys = {
  stages: new Set(["id", "name", "requirements", "completesAt"]),
  milestones: new Set(["id", "name", "requires"]),
};
/** The parts that are lists of their own beside the requirements. */
export type Part = keyof typeof partKeys;
/** Every list of parts a definition holds, the requirements with the rest. */
export type PartKind = "requirements" | Part;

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
export function patched<T extends object>(object: T, patch: Partial<T>, kept = requirementKeys): T {
  const out: Record<string, unknown> = { ...object, ...patch };
  for (const key of Object.keys(patch)) {
    const value = kept.has(key) ? out[key] : pruned(out[key]);
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out as T;
}

/**
 * An id for a new part, from its kind, unique across requirements, stages, and milestones, which
 * `dependsOn` names in one namespace, of the draft and of each of `saved`, its process's versions,
 * since a part that took an id an earlier version held would carry that part's decisions
 * (docs/process-definition.md, Versioning); never shown, and never changed by a rename.
 */
export const mintId = (
  def: Definition,
  kind: "requirement" | "stage" | "milestone",
  saved: Definition[],
): string =>
  uniqueId(
    kind,
    [def, ...saved].flatMap((d) =>
      [...d.requirements, ...(d.stages ?? []), ...d.milestones].map((p) => p.id),
    ),
  );

/** The kind of part each list holds, which names a new id. */
export const kindOf = {
  requirements: "requirement",
  stages: "stage",
  milestones: "milestone",
} as const;

/**
 * Whether the part `id` of `section` holds an id an earlier version gave a different part of its
 * kind: a saved version held it, the version the draft is edited from does not, and no version held
 * this part exactly. Verification refuses it (docs/process-definition.md, Versioning), as when
 * Keep my changes bases a draft on a version that removed a part the draft edited.
 */
export function retiredHere(
  def: Definition,
  section: PartKind,
  id: string,
  saved: Definition[],
  base: Definition | undefined,
): boolean {
  const of = (d: Definition | undefined) =>
    ((d?.[section] ?? []) as { id: string }[]).filter((p) => p.id === id);
  const part = of(def)[0];
  const held = saved.flatMap(of);
  return (
    part !== undefined &&
    held.length > 0 &&
    of(base).length === 0 &&
    !held.some((p) => sameValue(p, part))
  );
}

/**
 * The part `from` of `section` under the id `to`, and every place that names it with it: a
 * requirement in each `dependsOn`, `distinctFrom`, outcome's `returns`, stage, milestone, and the
 * impact policy; a milestone in each `dependsOn`, stage's start and end, and condition's block.
 */
export function renewId(def: Definition, section: PartKind, from: string, to: string): Definition {
  const swap = (x: string) => (x === from ? to : x);
  const each = (ids: string[]) => ids.map(swap);
  /** `object` with `key` mapped by `f`, untouched where it has none. */
  const at = <T extends object, K extends keyof T>(
    object: T,
    key: K,
    f: (v: NonNullable<T[K]>) => T[K],
  ) =>
    object[key] === undefined ? object : { ...object, [key]: f(object[key] as NonNullable<T[K]>) };
  const own = <T extends { id: string }>(list: T[] | undefined) =>
    list?.map((p) => (p.id === from ? { ...p, id: to } : p));
  if (section === "milestones")
    return withMilestoneRefs({ ...def, milestones: own(def.milestones) ?? [] }, swap);
  const requirement = (r: Requirement): Requirement => {
    const out = at(at(r, "dependsOn", each), "distinctFrom", each);
    return at(out, "outcomes", (outcomes) =>
      outcomes.map((o) => (section === "requirements" ? at(o, "returns", each) : o)),
    );
  };
  const out: Definition = {
    ...def,
    requirements: (section === "requirements"
      ? (own(def.requirements) ?? [])
      : def.requirements
    ).map(requirement),
    milestones: def.milestones.map((m) =>
      section === "requirements" ? { ...m, requires: each(m.requires) } : m,
    ),
  };
  if (def.stages)
    out.stages = (section === "stages" ? (own(def.stages) ?? []) : def.stages).map((s) =>
      section === "requirements" ? { ...s, requirements: each(s.requirements) } : s,
    );
  const perRequirement = def.impact?.perRequirement;
  if (
    section === "requirements" &&
    def.impact &&
    perRequirement &&
    Object.hasOwn(perRequirement, from)
  ) {
    const renamed = Object.fromEntries(
      Object.entries(perRequirement).map(([k, v]) => [swap(k), v]),
    );
    out.impact = { ...def.impact, perRequirement: renamed };
  }
  return out;
}

/** `base`, numbered from 2 until no id in `taken` has it. */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * An added step's id from its name: its slug, cut so `uniqueId`'s number, up to `-999`, keeps it
 * within the 64 characters an authored id takes (schemas A-5). Past that, the thousandth step of
 * one 60-character name, the id runs to 65 and add-requirement refuses it at its field.
 */
export const stepIdOf = (name: string, taken: Iterable<string>): string =>
  uniqueId(slugOf(name, "requirement", DEFINITION_ID_MAX - 4), taken);

/**
 * Adds an empty review with the id `id`, in a stage or none, for its card to fill, decided by
 * someone other than the person who submitted the case (docs/process-definition.md, Separation of
 * duties), and run after the last steps of its stage: the milestone that completes the stage, and
 * any that ends the case, requiring those steps require it too, so the stage, and the case, end
 * after it as a step list's run ends after its last step (authoring review B1).
 */
export function addRequirement(def: Definition, id: string, stageId: string | null): Definition {
  // Added at the foot of its stage, it runs after the steps there, as a step list runs in the
  // order shown (Zapier, Make; authoring A12); "At the same time" runs it beside them instead.
  const group = stackOf(def).find((g) => (g.stage?.id ?? null) === stageId);
  const last = group?.tiers.at(-1);
  const ends = (m: Milestone) =>
    (m.id === group?.stage?.completesAt || !!m.final) && m.requires.some((x) => last?.includes(x));
  const added: Definition = {
    ...def,
    milestones: def.milestones.map((m) => (ends(m) ? { ...m, requires: [...m.requires, id] } : m)),
    requirements: [
      ...def.requirements,
      {
        id,
        name: "",
        kind: "review",
        ...(last?.length ? { dependsOn: last } : {}),
        satisfiedBy: { any: true },
        assignment: { role: "" },
        distinctFromSubmitter: true,
      },
    ],
  };
  return stageId ? setStageOf(added, id, stageId) : added;
}

/**
 * A change of kind: a review or approval is kept from the person who submitted the case, as a new
 * one is; a submission or acknowledgement drops the rule, which only judgements carry.
 */
export const kindPatch = (kind: Requirement["kind"]): Partial<Requirement> => ({
  kind,
  distinctFromSubmitter: isJudgement(kind) || undefined,
});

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

/** The Process's own reminders, or none, so the Organization's default applies. */
export function setReminders(def: Definition, reminders: Definition["reminders"]): Definition {
  const { reminders: _, ...rest } = def;
  return reminders ? { ...rest, reminders } : rest;
}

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
 * Moves a step up (-1) or down (1) in the column, as Zapier's and Make's step lists run in the
 * order shown (authoring A12): beside another that runs at the same time, the two swap places; past
 * the step it waits for, the two swap the order they run in: the moved step waits for what that
 * step waited for, that step now waits for it, and whatever waited for the moved step waits for the
 * other; `def` itself when there is no move.
 */
export function moveRequirement(def: Definition, id: string, delta: -1 | 1): Definition {
  const moved = movedRequirement(def, id, delta);
  return moved === def || cycleIn(moved) ? def : moved;
}

/**
 * Why a move the column would offer is refused: it would make the step wait, through steps or
 * milestones of other stages, for itself (authoring review S2); undefined when it is not refused.
 */
export function moveRefusal(def: Definition, id: string, delta: -1 | 1): string | undefined {
  const moved = movedRequirement(def, id, delta);
  if (moved === def || !cycleIn(moved)) return undefined;
  const name = def.requirements.find((r) => r.id === id)?.name || "This step";
  return `${name} cannot move ${delta < 0 ? "up" : "down"}: it would then wait, through steps in other stages, for itself.`;
}

/**
 * Whether the definition waits in a circle: a step for what it waits for, a milestone for what it
 * requires, and a step in a stage for the milestone that stage begins at, across every stage.
 */
function cycleIn(def: Definition): boolean {
  const edges = new Map<string, string[]>();
  const add = (from: string, to: string) => edges.set(from, [...(edges.get(from) ?? []), to]);
  for (const r of def.requirements) for (const d of r.dependsOn ?? []) add(`r:${r.id}`, d);
  for (const m of def.milestones) for (const x of m.requires) add(`m:${m.id}`, `r:${x}`);
  for (const s of def.stages ?? [])
    if (s.entersWhen) for (const x of s.requirements) add(`r:${x}`, `m:${s.entersWhen}`);
  const milestones = new Set(def.milestones.map((m) => m.id));
  // A step's dependsOn names a step or a milestone by id.
  const node = (to: string) => (to.includes(":") ? to : milestones.has(to) ? `m:${to}` : `r:${to}`);
  const state = new Map<string, "open" | "done">();
  const visit = (n: string): boolean => {
    if (state.get(n) === "done") return false;
    if (state.get(n) === "open") return true;
    state.set(n, "open");
    const found = (edges.get(n) ?? []).some((to) => visit(node(to)));
    state.set(n, "done");
    return found;
  };
  return [...edges.keys()].some((n) => visit(n));
}

function movedRequirement(def: Definition, id: string, delta: -1 | 1): Definition {
  const tiers = stackOf(def).find((g) => g.tiers.flat().includes(id))?.tiers ?? [];
  const at = tiers.findIndex((t) => t.includes(id));
  const tier = tiers[at] ?? [];
  const beside = tier[tier.indexOf(id) + delta];
  if (beside) return swapPlaces(def, id, beside);
  if (delta < 0) {
    const before = tiers[at - 1]?.filter((p) => waitsOn(def, id).includes(p)) ?? [];
    return before.length === 1 ? swapRuns(def, before[0] as string, id) : def;
  }
  const after = tiers[at + 1]?.filter((q) => waitsOn(def, q).includes(id)) ?? [];
  return after.length === 1 && tier.length === 1 ? swapRuns(def, id, after[0] as string) : def;
}

const waitsOn = (def: Definition, id: string) =>
  def.requirements.find((r) => r.id === id)?.dependsOn ?? [];

/** Two steps that run at the same time, swapped in the definition's order, the case page's. */
function swapPlaces(def: Definition, a: string, b: string): Definition {
  const at = (x: string) => def.requirements.findIndex((r) => r.id === x);
  const [i, j] = [at(a), at(b)];
  const requirements = [...def.requirements];
  [requirements[i], requirements[j]] = [
    requirements[j] as Requirement,
    requirements[i] as Requirement,
  ];
  return { ...def, requirements };
}

/**
 * `later`, which waits for `first`, now runs before it, as `moveRequirement` says; a milestone that
 * required `later` alone of the two, and so implied `first`, now requires `first` too, so what it
 * means holds (authoring review S2), and What changes says it.
 */
function swapRuns(def: Definition, first: string, later: string): Definition {
  const earlier = waitsOn(def, first);
  const others = waitsOn(def, later).filter((d) => d !== first);
  const requirements = def.requirements.map((r) => {
    if (r.id === later) return withDependsOn(r, [...new Set([...earlier, ...others])]);
    if (r.id === first) return withDependsOn(r, [later]);
    const deps = r.dependsOn ?? [];
    return deps.includes(later)
      ? withDependsOn(r, [...new Set(deps.map((d) => (d === later ? first : d)))])
      : r;
  });
  const milestones = def.milestones.map((m) =>
    m.requires.includes(later) && !m.requires.includes(first)
      ? { ...m, requires: [...m.requires, first] }
      : m,
  );
  return { ...def, requirements, milestones };
}

const withDependsOn = (r: Requirement, dependsOn: string[]): Requirement => {
  const { dependsOn: _, ...rest } = r;
  return dependsOn.length ? { ...rest, dependsOn } : rest;
};

/** The step just above `id` in the column, and whether `id` runs at the same time as it (A12). */
export function stepAbove(def: Definition, id: string) {
  const tiers = stackOf(def).find((g) => g.tiers.flat().includes(id))?.tiers ?? [];
  const order = tiers.flat();
  const above = order[order.indexOf(id) - 1];
  if (above === undefined) return undefined;
  const sameTime = tiers.some((t) => t.includes(id) && t.includes(above));
  return { id: above, sameTime };
}

/**
 * "At the same time as the one above" (A12): on, the step waits for what the step above waits
 * for in place of that step, so the two run together; off, it waits for the step above in place of
 * what that step waits for. Its other waits stay, so off undoes on (authoring review S1).
 */
export function setSameTime(def: Definition, id: string, on: boolean): Definition {
  const above = stepAbove(def, id);
  if (!above) return def;
  const own = waitsOn(def, id);
  const aboveWaits = waitsOn(def, above.id);
  const dependsOn = [
    ...new Set(
      on
        ? [...own.filter((d) => d !== above.id), ...aboveWaits]
        : [...own.filter((d) => !aboveWaits.includes(d)), above.id],
    ),
  ];
  return {
    ...def,
    requirements: def.requirements.map((r) => (r.id === id ? withDependsOn(r, dependsOn) : r)),
  };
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

/** Adds an empty stage, or milestone, with the id `id`, last, for its card to fill. */
export const addPart = (def: Definition, section: Part, id: string): Definition => ({
  ...def,
  [section]: [
    ...(def[section] ?? []),
    section === "stages"
      ? { id, name: "", requirements: [], completesAt: "" }
      : { id, name: "", requires: [] },
  ],
});

export function updatePart(
  def: Definition,
  section: Part,
  id: string,
  patch: Partial<Stage> | Partial<Milestone>,
): Definition {
  const list = def[section] as { id: string }[] | undefined;
  if (!list) return def;
  return {
    ...def,
    [section]: list.map((p) => (p.id === id ? patched(p, patch, partKeys[section]) : p)),
  };
}

/** Removes a stage alone, its requirements left with none, and `stages` with the last. */
export function removeStage(def: Definition, id: string): Definition {
  const { stages, ...rest } = def;
  const kept = stages?.filter((s) => s.id !== id) ?? [];
  return kept.length ? { ...rest, stages: kept } : rest;
}

/**
 * `def` with each place that names a milestone mapped by `to`: each requirement's `dependsOn`, each
 * outcome condition's `blocks`, and each stage's start and end. `null` takes the milestone away: a
 * wait or a start is dropped, a condition holds the case's closing instead, and a stage's end is
 * left empty for the check to mark "Choose a milestone.". A part no id in which maps elsewhere is
 * returned as it was.
 */
function withMilestoneRefs(def: Definition, to: (id: string) => string | null): Definition {
  const moved = (id: string) => to(id) !== id;
  const requirement = (r: Requirement): Requirement => {
    const patch: Partial<Requirement> = {};
    if (r.dependsOn?.some(moved)) patch.dependsOn = r.dependsOn.flatMap((x) => to(x) ?? []);
    const outcomes = r.outcomes?.map((o) => {
      const blocks = o.condition?.blocks;
      if (!o.condition || !blocks || !("milestone" in blocks) || !moved(blocks.milestone)) return o;
      const milestone = to(blocks.milestone);
      return {
        ...o,
        condition: {
          ...o.condition,
          blocks: milestone === null ? { closure: true as const } : { milestone },
        },
      };
    });
    if (outcomes?.some((o, i) => o !== r.outcomes?.[i])) patch.outcomes = outcomes;
    return Object.keys(patch).length ? patched(r, patch) : r;
  };
  const out: Definition = { ...def, requirements: def.requirements.map(requirement) };
  if (def.stages)
    out.stages = def.stages.map((s) =>
      moved(s.completesAt) || (s.entersWhen !== undefined && moved(s.entersWhen))
        ? patched(
            s,
            {
              entersWhen: s.entersWhen === undefined ? undefined : (to(s.entersWhen) ?? undefined),
              completesAt: to(s.completesAt) ?? "",
            },
            partKeys.stages,
          )
        : s,
    );
  return out;
}

/**
 * Removes a milestone and what waits for it or is entered at it; an outcome condition that held it
 * holds the case's closing instead, and a stage that completes at it is left to choose another, so
 * the check marks its field.
 */
export function removeMilestone(def: Definition, id: string): Definition {
  return withMilestoneRefs(
    { ...def, milestones: def.milestones.filter((m) => m.id !== id) },
    (x) => (x === id ? null : x),
  );
}

/** How many outcome conditions hold the milestone `id`, which removing it moves to the closing. */
export const conditionsHolding = (def: Definition, id: string): number =>
  def.requirements
    .flatMap((r) => r.outcomes ?? [])
    .filter((o) => {
      const blocks = o.condition?.blocks;
      return blocks !== undefined && "milestone" in blocks && blocks.milestone === id;
    }).length;

/** `list` with the part `id` swapped with the one before (-1) or after (1) it; `list` with none. */
export function swapped<T extends { id: string }>(list: T[], id: string, delta: -1 | 1): T[] {
  const i = list.findIndex((x) => x.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j] as T, out[i] as T];
  return out;
}

export function movePart(def: Definition, section: Part, id: string, delta: -1 | 1): Definition {
  const list = def[section] as { id: string }[] | undefined;
  const moved = list && swapped(list, id, delta);
  return moved === list ? def : { ...def, [section]: moved };
}

export type Comparison = "is" | (typeof comparisons)[number];
/** A value the editor types or chooses: no day, which the API sets. */
type Value = Exclude<Literal, { date: string }>;
/** One test of an applicability as the editor sets it: an attribute, a comparison, and a value. */
export interface Condition {
  attribute: string;
  op: Comparison;
  value: Value;
}

const isValue = (test: UnaryTest): test is Value => test === null || typeof test !== "object";

/**
 * A requirement's applicability as the editor's tests, each one value; null when it holds more, or
 * composes, ranges, or names a day or a table, which the API sets.
 */
export function conditionsOf(r: Requirement): Condition[] | null {
  const when = r.appliesWhen ?? { all: [] };
  if (!("all" in when)) return null;
  const out = when.all.map((part) => {
    if (!("attribute" in part)) return null;
    const { attribute, is } = part;
    const test = Array.isArray(is) && is.length === 1 ? is[0] : undefined;
    const [op, value]: [Comparison, UnaryTest | undefined] =
      test !== null && typeof test === "object" && "op" in test
        ? [test.op, test.value]
        : ["is", test];
    return value !== undefined && isValue(value) ? { attribute, op, value } : null;
  });
  return out.every((c) => c !== null) ? out : null;
}

/**
 * The applicability the tests set; none for none. A comparison's value is sent as it stands, a
 * number or, while it is still being typed, not one, which the check refuses.
 */
export const applicabilityOf = (conditions: Condition[]): Requirement["appliesWhen"] =>
  conditions.length
    ? {
        all: conditions.map(({ attribute, op, value }) => ({
          attribute,
          is: [op === "is" ? value : ({ op, value } as UnaryTest)],
        })),
      }
    : undefined;

/** The impact policy's three triggers, for the process or one requirement (principle 7). */
export type ImpactTriggers = Pick<
  ImpactPolicy,
  "onEvidenceSuperseded" | "onFactChange" | "onDependencyReopen"
>;

/** What each trigger does to a decision made before it: asks again, or keeps it. */
export type ImpactEffects = Record<keyof ImpactTriggers, "reconfirm" | "keep">;

/** Each trigger as it takes effect: as set, else asked again, as the engine reads it. */
export const impactTriggers = (triggers: ImpactTriggers | undefined): ImpactEffects => ({
  onEvidenceSuperseded: triggers?.onEvidenceSuperseded ?? "reconfirm",
  onFactChange: triggers?.onFactChange ?? "reconfirm",
  onDependencyReopen: triggers?.onDependencyReopen ?? "reconfirm",
});

/** The triggers set, a trigger asked again left out, since that is what none says. */
const setTriggers = (triggers: ImpactTriggers): ImpactTriggers =>
  Object.fromEntries(Object.entries(triggers).filter(([, v]) => v === "keep" || v === "reconfirm"));

/**
 * The process's own impact policy (AUT-X2): each trigger as chosen, asking again left out as the
 * default it is; with nothing set and no requirement's own, no policy.
 */
export function setImpact(def: Definition, triggers: ImpactTriggers): Definition {
  const own = Object.fromEntries(
    Object.entries(setTriggers(triggers)).filter(([, v]) => v === "keep"),
  ) as ImpactTriggers;
  const perRequirement = def.impact?.perRequirement;
  const impact = { ...own, ...(perRequirement ? { perRequirement } : {}) };
  const { impact: _, ...rest } = def;
  return Object.keys(impact).length ? { ...rest, impact } : rest;
}

/**
 * One requirement's own triggers, over the process's: each set, the rest as the process sets them;
 * with none set, it follows the process.
 */
export function setRequirementImpact(
  def: Definition,
  id: string,
  triggers: ImpactTriggers,
): Definition {
  const own = setTriggers(triggers);
  const { [id]: _, ...others } = def.impact?.perRequirement ?? {};
  const perRequirement = Object.keys(own).length ? { ...others, [id]: own } : others;
  const { perRequirement: __, ...process } = def.impact ?? {};
  const impact = { ...process, ...(Object.keys(perRequirement).length ? { perRequirement } : {}) };
  const { impact: ___, ...rest } = def;
  return Object.keys(impact).length ? { ...rest, impact } : rest;
}

/** `list` with the item at `at` moved one place by `delta`; the same list where it cannot move. */
export function movedAt<T>(list: readonly T[], at: number, delta: -1 | 1): readonly T[] {
  const to = at + delta;
  if (at < 0 || at >= list.length || to < 0 || to >= list.length) return list;
  const out = [...list];
  [out[at], out[to]] = [out[to] as T, out[at] as T];
  return out;
}
