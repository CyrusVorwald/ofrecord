import {
  type Applicability,
  defaultEnforcement,
  type Enforcement,
  type ImpactPolicy,
  type Milestone,
  type Outcome,
  type ProcessDefinition,
  type Requirement,
  type RuleTable,
  type Stage,
  type Test,
} from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";

/** Defaults from docs/process-definition.md applied at verification and evaluation; the saved definition is as authored. */
type ImpactTriggers = Required<Omit<ImpactPolicy, "perRequirement">>;

interface NormalizedOutcome extends Outcome {
  returns: string[];
}

export interface NormalizedRequirement extends Requirement {
  enforcement: Enforcement;
  outcomes: NormalizedOutcome[];
  reassignableByAssignee: boolean;
  impact: ImpactTriggers;
  stageId?: string;
  /** Requirement ids in `dependsOn`. */
  requirementDependencies: string[];
  /** Milestone ids in `dependsOn` plus the Stage's entry Milestone. */
  milestoneDependencies: string[];
  /** The rule tables its applicability reads, as the definition holds them. */
  tables: RuleTable[];
  /** Attribute slugs its applicability reads, a table's inputs included. */
  reads: string[];
  /**
   * Takes a file of any type its Process definition asks for, required or not: a Condition's
   * owner's, set where the Condition adds it, since it is asked for what the decider wrote
   * (`takesAnyType`; clarity critique, requester).
   */
  takesAnyType?: true;
}

export interface Normalized {
  definition: ProcessDefinition;
  requirements: Map<string, NormalizedRequirement>;
  milestones: Map<string, Milestone>;
  stages: Map<string, Stage>;
  /** Requirement ids in definition order. */
  order: string[];
}

/** An Outcome that counts toward satisfaction: `satisfies`, or `satisfies_with_condition` (2). */
export const isSatisfying = (effect: Outcome["effect"]): boolean =>
  effect === "satisfies" || effect === "satisfies_with_condition";

/** Every Outcome but a satisfying one needs a reason (docs/product-principles.md, 11). */
export const needsRationale = (effect: Outcome["effect"]): boolean => !isSatisfying(effect);

/** Return is part of the default only when the Requirement has something to return to. */
function defaultOutcomes(kind: Requirement["kind"], canReturn: boolean): Outcome[] {
  const satisfies: Outcome = {
    name: kind === "submission" ? "Submit" : kind === "acknowledgement" ? "Acknowledge" : "Approve",
    effect: "satisfies",
  };
  if (kind === "acknowledgement" || !canReturn) return [satisfies];
  return [satisfies, { name: "Return", effect: "returns" }];
}

function impactFor(policy: ImpactPolicy | undefined, requirementId: string): ImpactTriggers {
  const per = policy?.perRequirement?.[requirementId];
  return {
    onEvidenceSuperseded: per?.onEvidenceSuperseded ?? policy?.onEvidenceSuperseded ?? "reconfirm",
    onFactChange: per?.onFactChange ?? policy?.onFactChange ?? "reconfirm",
    onDependencyReopen: per?.onDependencyReopen ?? policy?.onDependencyReopen ?? "reconfirm",
  };
}

/**
 * Each requirement's outcomes as a decider is offered them, by its id: its own, else the kind's
 * default, each `returns` what it sends back, its default too (AUT-X2), so an editor shows the
 * engine's rule and keeps none of its own.
 */
export function offeredOutcomes(
  definition: ProcessDefinition,
): Record<string, { name: string; effect: Outcome["effect"]; returns: string[] }[]> {
  return Object.fromEntries(
    definition.requirements.map((r) => [
      r.id,
      normalizeRequirement(r, definition).outcomes.map((o) => ({
        name: o.name,
        effect: o.effect,
        returns: o.returns,
      })),
    ]),
  );
}

/** Normalizes one Requirement against the definition it lives in (also used for inline additions). */
export function normalizeRequirement(
  requirement: Requirement,
  definition: ProcessDefinition,
): NormalizedRequirement {
  const milestoneIds = new Set(definition.milestones.map((m) => m.id));
  const requirementIds = new Set(definition.requirements.map((r) => r.id));
  const stage = definition.stages?.find((s) => s.requirements.includes(requirement.id));
  const dependsOn = [...new Set(requirement.dependsOn)];
  const requirementDependencies = dependsOn.filter(
    (d) => requirementIds.has(d) || !milestoneIds.has(d),
  );
  const milestoneDependencies = dependsOn.filter(
    (d) => milestoneIds.has(d) && !requirementIds.has(d),
  );
  if (stage?.entersWhen && !milestoneDependencies.includes(stage.entersWhen))
    milestoneDependencies.push(stage.entersWhen);
  const defaultReturns = [
    ...requirementDependencies,
    ...milestoneDependencies.flatMap(
      (id) => definition.milestones.find((m) => m.id === id)?.requires ?? [],
    ),
  ].filter((id, i, all) => id !== requirement.id && all.indexOf(id) === i);
  const outcomes = (
    requirement.outcomes ?? defaultOutcomes(requirement.kind, defaultReturns.length > 0)
  ).map((o) => ({
    ...o,
    returns: o.effect === "returns" ? (o.returns ?? defaultReturns) : [],
  }));
  return {
    ...requirement,
    enforcement: requirement.enforcement ?? defaultEnforcement,
    outcomes,
    reassignableByAssignee:
      requirement.reassignableByAssignee ??
      (requirement.kind === "submission" || requirement.kind === "acknowledgement"),
    impact: impactFor(definition.impact, requirement.id),
    ...(stage ? { stageId: stage.id } : {}),
    requirementDependencies,
    milestoneDependencies,
    ...reading(leaves(requirement.appliesWhen), definition.tables),
  };
}

export function normalize(definition: ProcessDefinition): Normalized {
  const requirements = new Map<string, NormalizedRequirement>();
  for (const r of definition.requirements)
    requirements.set(r.id, normalizeRequirement(r, definition));
  return {
    definition,
    requirements,
    milestones: new Map(definition.milestones.map((m) => [m.id, m])),
    stages: new Map((definition.stages ?? []).map((s) => [s.id, s])),
    order: definition.requirements.map((r) => r.id),
  };
}

/** A test of a rule table's result. */
export type TableTest = Extract<Applicability, { table: string }>;

/** The tests an applicability composes, each of an Attribute or of a table, in the order written. */
export function leaves(a: Applicability | Test | undefined): (Test | TableTest)[] {
  if (!a) return [];
  if ("all" in a) return a.all.flatMap(leaves);
  if ("any" in a) return a.any.flatMap(leaves);
  if ("not" in a) return leaves(a.not);
  return [a];
}

/** The rule tables some tests read, and the Attribute slugs they read, a table's inputs included, each once. */
export function reading(
  tests: (Test | TableTest)[],
  tables: RuleTable[] = [],
): { tables: RuleTable[]; reads: string[] } {
  const read = tables.filter((t) => tests.some((x) => "table" in x && x.table === t.id));
  const slugs = [
    ...tests.flatMap((x) => ("attribute" in x ? [x.attribute] : [])),
    ...read.flatMap((t) => t.inputs.map((i) => i.attribute)),
  ];
  return { tables: read, reads: [...new Set(slugs)] };
}

/**
 * The dependency graph of docs/process-definition.md, Verification: Requirement to Requirement and
 * to Milestone from `dependsOn`, Milestone to Requirement from `requires`, Requirement to entry
 * Milestone for Stage members. Node ids are prefixed so a Requirement and a Milestone may share an id.
 */
export type Node = `r:${string}` | `m:${string}`;

export const requirementNode = (id: string): Node => `r:${id}`;
export const milestoneNode = (id: string): Node => `m:${id}`;
export const isRequirementNode = (node: Node): boolean => node.startsWith("r:");
/** The Requirement or Milestone id a node names. */
export const nodeId = (node: Node): string => node.slice(2);

export function graph(n: Normalized): Map<Node, Node[]> {
  const edges = new Map<Node, Node[]>();
  const add = (from: Node, to: Node) => {
    const list = edges.get(from) ?? [];
    if (!list.includes(to)) list.push(to);
    edges.set(from, list);
  };
  for (const r of n.requirements.values()) {
    const node = requirementNode(r.id);
    edges.set(node, []);
    for (const d of r.requirementDependencies) add(node, requirementNode(d));
    for (const m of r.milestoneDependencies) add(node, milestoneNode(m));
  }
  for (const m of n.milestones.values()) {
    const node = milestoneNode(m.id);
    edges.set(node, []);
    for (const r of m.requires) add(node, requirementNode(r));
  }
  return edges;
}

/** Every node reachable from `start` along edges, excluding `start` unless it is on a cycle. */
export function ancestors(edges: Map<Node, Node[]>, start: Node): Set<Node> {
  const seen = new Set<Node>();
  const stack = [...(edges.get(start) ?? [])];
  while (stack.length) {
    const node = stack.pop() as Node;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(edges.get(node) ?? []));
  }
  return seen;
}

/** Finds one cycle, as the ordered node list that closes on itself, or null. Node order is deterministic. */
export function findCycle(edges: Map<Node, Node[]>): Node[] | null {
  const state = new Map<Node, "open" | "done">();
  const path: Node[] = [];
  const visit = (node: Node): Node[] | null => {
    const s = state.get(node);
    if (s === "done") return null;
    if (s === "open") return path.slice(path.indexOf(node));
    state.set(node, "open");
    path.push(node);
    for (const next of [...(edges.get(node) ?? [])].sort(byCodeUnit)) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(node, "done");
    return null;
  };
  for (const node of [...edges.keys()].sort(byCodeUnit)) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return null;
}
