/**
 * Verification-on-save (brief §3). Explores the reachability graph of the
 * compiled net and reports findings in plain language only.
 */
import type { ProcessDefinition } from "./definition.js";
import { compile, enabled, fire, initialMarking, isFinal, markingKey, type Marking, type WorkflowNet, type Transition } from "./net.js";

export interface Finding {
  level: "ok" | "warning" | "blocking";
  message: string;
}

export interface VerificationReport {
  sound: boolean;
  findings: Finding[];
}

const STATE_CAP = 50_000;
const TOKEN_CAP = 4; // per-place bound; exceeding it indicates an unbounded loop

interface Exploration {
  states: Map<string, Marking>;
  edges: Map<string, Array<{ t: Transition; to: string }>>;
  firedTransitions: Set<string>;
  overflow: boolean;
  capped: boolean;
}

function explore(net: WorkflowNet, from: Marking): Exploration {
  const states = new Map<string, Marking>();
  const edges = new Map<string, Array<{ t: Transition; to: string }>>();
  const fired = new Set<string>();
  let overflow = false, capped = false;
  const queue: Marking[] = [from];
  states.set(markingKey(from), from);
  while (queue.length > 0) {
    if (states.size > STATE_CAP) { capped = true; break; }
    const m = queue.shift()!;
    const key = markingKey(m);
    const out: Array<{ t: Transition; to: string }> = [];
    for (const t of enabled(net, m)) {
      fired.add(t.id);
      const next = fire(m, t);
      if (Object.values(next).some((n) => n > TOKEN_CAP)) { overflow = true; continue; }
      const nk = markingKey(next);
      out.push({ t, to: nk });
      if (!states.has(nk)) { states.set(nk, next); queue.push(next); }
    }
    edges.set(key, out);
  }
  return { states, edges, firedTransitions: fired, overflow, capped };
}

/** Set of state keys from which the final marking is reachable (reverse BFS). */
function coFinal(ex: Exploration, net: WorkflowNet): Set<string> {
  const finals = new Set<string>();
  for (const [k, m] of ex.states) if (isFinal(net, m)) finals.add(k);
  const rev = new Map<string, string[]>();
  for (const [fromKey, outs] of ex.edges)
    for (const { to } of outs) {
      if (!rev.has(to)) rev.set(to, []);
      rev.get(to)!.push(fromKey);
    }
  const seen = new Set(finals);
  const queue = [...finals];
  while (queue.length > 0) {
    const k = queue.shift()!;
    for (const p of rev.get(k) ?? []) if (!seen.has(p)) { seen.add(p); queue.push(p); }
  }
  return seen;
}

export function verify(def: ProcessDefinition): VerificationReport {
  const findings: Finding[] = [];
  let net: WorkflowNet;
  try {
    net = compile(def);
  } catch (e) {
    return { sound: false, findings: [{ level: "blocking", message: (e as Error).message }] };
  }

  const ex = explore(net, initialMarking(net));

  if (ex.overflow)
    findings.push({ level: "blocking", message: "A loop in this process can repeat without limit, piling up work that never resolves. Add an exit condition to the loop." });
  if (ex.capped)
    findings.push({ level: "warning", message: "This process is too large to check exhaustively; verification covered the first 50,000 states." });

  const co = coFinal(ex, net);
  const stuck: string[] = [];
  for (const [k, m] of ex.states) {
    if (!co.has(k) && !isFinal(net, m)) stuck.push(k);
  }
  if (stuck.length > 0) {
    // Name the steps whose places hold tokens in a stuck state, for a useful sentence.
    const sample = ex.states.get(stuck[0])!;
    const stuckPlaces = Object.keys(sample).filter((p) => p !== net.sink).join(", ");
    findings.push({
      level: "blocking",
      message: `A case can get stuck and never reach a final decision (for example, waiting at: ${humanizePlaces(stuckPlaces)}). Check that every step's outcomes lead somewhere.`,
    });
  }

  // Proper completion: any state containing a sink token must be exactly the final marking.
  for (const [, m] of ex.states) {
    if ((m[net.sink] ?? 0) >= 1 && !isFinal(net, m)) {
      findings.push({
        level: "blocking",
        message: "A case can be finished while other branches of it are still open. Make sure parallel branches come back together before the final decision.",
      });
      break;
    }
  }

  // Dead transitions.
  for (const t of net.transitions) {
    if (t.id === "__start__") continue;
    if (!ex.firedTransitions.has(t.id)) {
      findings.push({ level: "warning", message: `The outcome “${t.outcome}” on step “${t.stepId}” can never happen. Remove it or fix the path that should lead there.` });
    }
  }

  // Mandatory-step bypass: remove the step's transitions; if completion is still reachable, flag.
  for (const step of def.steps) {
    if (!step.mandatory) continue;
    const reduced: WorkflowNet = { ...net, transitions: net.transitions.filter((t) => t.stepId !== step.id) };
    const ex2 = explore(reduced, initialMarking(reduced));
    let reachable = false;
    for (const [, m] of ex2.states) if (isFinal(reduced, m)) { reachable = true; break; }
    if (reachable) {
      findings.push({
        level: "blocking",
        message: `A case can reach a final decision without passing “${step.name}”, which is marked as required. Close the path that skips it.`,
      });
    }
  }

  const sound = !findings.some((f) => f.level === "blocking");
  if (sound && findings.length === 0)
    findings.push({ level: "ok", message: "Every case reaches a final decision, no step is unreachable, and all required steps are always performed." });
  return { sound, findings };
}

function humanizePlaces(s: string): string {
  return s
    .replaceAll("p_in_", "step ")
    .replaceAll(/p_([\w-]+)_to_([\w-]+)/g, "the hand-off from $1 to $2")
    .replaceAll("__source__", "the start")
    .replaceAll("_", " ");
}
