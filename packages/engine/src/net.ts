/**
 * Compile a ProcessDefinition to a workflow net.
 * Internal only — nothing here is user-facing (brief §3, acceptance criterion:
 * no user-facing surface uses these names).
 */
import type { ProcessDefinition } from "./definition.js";

export interface Transition {
  id: string;          // `${stepId}::${outcomeName}`
  stepId: string;
  outcome: string;
  pre: string[];       // place ids consumed
  post: string[];      // place ids produced
}

export interface WorkflowNet {
  places: Set<string>;
  transitions: Transition[];
  source: string;      // initial place
  sink: string;        // final place
}

export type Marking = Record<string, number>;

const SRC = "__source__";
const SINK = "__sink__";

/** Edges into a join:"all" step get distinct places (one per origin);
 *  edges into a join:"any" step share a single merge place. */
export function compile(def: ProcessDefinition): WorkflowNet {
  const places = new Set<string>([SRC, SINK]);
  const transitions: Transition[] = [];
  const stepById = new Map(def.steps.map((s) => [s.id, s]));

  // Determine each step's input places.
  const inPlaces = new Map<string, string[]>();
  const anyPlace = (stepId: string) => `p_in_${stepId}`;

  const addInput = (target: string, origin: string) => {
    const step = stepById.get(target);
    if (!step) throw new Error(`Unknown step "${target}" referenced from "${origin}"`);
    const list = inPlaces.get(target) ?? [];
    if ((step.join ?? "any") === "all") {
      const p = `p_${origin}_to_${target}`;
      list.push(p);
      places.add(p);
    } else {
      if (!list.includes(anyPlace(target))) list.push(anyPlace(target));
      places.add(anyPlace(target));
    }
    inPlaces.set(target, list);
    return (step.join ?? "any") === "all" ? `p_${origin}_to_${target}` : anyPlace(target);
  };

  // Start edges
  const startPosts: string[] = [];
  for (const s of def.start) startPosts.push(addInput(s, "START"));
  transitions.push({ id: "__start__", stepId: "__start__", outcome: "start", pre: [SRC], post: startPosts });

  // Outcome edges — build target places first, then transitions.
  const outcomeTargets = new Map<string, string[]>(); // `${stepId}::${outcome}` -> post places
  for (const step of def.steps) {
    for (const o of step.outcomes) {
      const targets = Array.isArray(o.to) ? o.to : [o.to];
      const post: string[] = [];
      for (const t of targets) {
        if (t === "END") post.push(SINK);
        else post.push(addInput(t, step.id));
      }
      outcomeTargets.set(`${step.id}::${o.name}`, post);
    }
  }
  for (const step of def.steps) {
    const pre = inPlaces.get(step.id) ?? [];
    for (const o of step.outcomes) {
      transitions.push({
        id: `${step.id}::${o.name}`,
        stepId: step.id,
        outcome: o.name,
        pre: [...pre],
        post: outcomeTargets.get(`${step.id}::${o.name}`)!,
      });
    }
  }
  return { places, transitions, source: SRC, sink: SINK };
}

export function initialMarking(net: WorkflowNet): Marking {
  return { [net.source]: 1 };
}

export function enabled(net: WorkflowNet, m: Marking): Transition[] {
  return net.transitions.filter((t) => t.pre.every((p) => (m[p] ?? 0) >= 1));
}

export function fire(m: Marking, t: Transition): Marking {
  const next: Marking = { ...m };
  for (const p of t.pre) {
    next[p] = (next[p] ?? 0) - 1;
    if (next[p] === 0) delete next[p];
  }
  for (const p of t.post) next[p] = (next[p] ?? 0) + 1;
  return next;
}

export function markingKey(m: Marking): string {
  return Object.keys(m).sort().map((k) => `${k}=${m[k]}`).join(",");
}

export function isFinal(net: WorkflowNet, m: Marking): boolean {
  const keys = Object.keys(m);
  return keys.length === 1 && keys[0] === net.sink && m[net.sink] === 1;
}
