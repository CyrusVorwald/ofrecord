import { isSatisfying, type NormalizedRequirement } from "../definition.ts";
import type { CaseState, Change, Decision } from "../state.ts";
import type { EvidenceAnalysis } from "./evidence.ts";

export type Trigger =
  | { kind: "evidence"; evidenceId: string; sequence: number; at: Date }
  | { kind: "fact"; attribute: string; sequence: number; at: Date }
  | { kind: "dependency"; requirementId: string; change: Change; sequence: number; at: Date }
  | { kind: "migration"; sequence: number; at: Date };

export interface DecisionAnalysis {
  /** Decisions on this Requirement since its last reset, in order. */
  counted: Decision[];
  /** Ids of Decisions a later reset or removal superseded. */
  superseded: Set<string>;
  affected: Map<string, Trigger[]>;
  /** Distinct deciders among unaffected satisfying Decisions, each person counted once. */
  deciders: Set<string>;
  /**
   * Everyone holding a place through those Decisions: the delegate and the Actor acted for, since a
   * person holds one place either way (docs/case-model.md, Authority).
   */
  placed: Set<string>;
  needed: number;
  satisfied: boolean;
  lastReset: number;
  /** The veto in force (2): it blocks the Requirement however many satisfy it. */
  veto?: Decision;
}

/**
 * The last change that supersedes earlier Decisions on the Requirement: a reopen, a Return it
 * received, a Return it made (the returning Requirement stays open), or a removal.
 */
function lastReset(state: CaseState, requirementId: string): number {
  let last = 0;
  for (const c of state.changes) {
    if (
      ((c.kind === "reopened" || c.kind === "removed") && c.requirementId === requirementId) ||
      (c.kind === "returned" &&
        (c.requirementId === requirementId || c.byRequirementId === requirementId))
    ) {
      last = Math.max(last, c.sequence);
    }
  }
  return last;
}

/** The latest reconfirmation of a Decision, which carries the Evidence it was affirmed against. */
const latestReconfirm = (state: CaseState, decisionId: string): Decision | undefined =>
  state.decisions.findLast((d) => d.kind === "reconfirm" && d.reconfirmsDecisionId === decisionId);

/** The item that currently stands in for a superseded one, following the chain; a loop stops at its first repeat. */
export function currentOf(id: string, evidence: EvidenceAnalysis): string {
  const seen = new Set<string>();
  let current = id;
  while (!seen.has(current)) {
    seen.add(current);
    const next = evidence.superseded.get(current);
    if (!next) break;
    current = next.id;
  }
  return current;
}

/** The changes its impact policy reconfirms a Decision after: a migration that tightened it, a dependency reopened or returned. */
function changeTriggers(requirement: NormalizedRequirement, state: CaseState): Trigger[] {
  const { impact } = requirement;
  return state.changes.flatMap((c): Trigger[] => {
    const at = { sequence: c.sequence, at: c.at };
    if (c.kind === "migrated" && impact.onFactChange === "reconfirm")
      return c.requirementIds.includes(requirement.id) ? [{ kind: "migration", ...at }] : [];
    const dependency = (c.kind === "reopened" || c.kind === "returned") && c.requirementId;
    return dependency &&
      impact.onDependencyReopen === "reconfirm" &&
      requirement.requirementDependencies.includes(dependency)
      ? [{ kind: "dependency", requirementId: dependency, change: c, ...at }]
      : [];
  });
}

/**
 * What affects a Decision since it or its latest reconfirmation, in order: a reconfirmation affirmed
 * the Decision against the Evidence it cites, which is what a later change must touch.
 */
function triggersFor(
  decision: Decision,
  requirement: NormalizedRequirement,
  state: CaseState,
  evidence: EvidenceAnalysis,
): Trigger[] {
  const reconfirm = latestReconfirm(state, decision.id);
  const since = Math.max(decision.sequence, reconfirm?.sequence ?? 0);
  const { impact } = requirement;
  const cited =
    impact.onEvidenceSuperseded === "reconfirm" ? (reconfirm ?? decision).evidenceIds : [];
  const facts = impact.onFactChange === "reconfirm" ? state.factChanges : [];
  return [
    ...cited.flatMap((id): Trigger[] => {
      const by = evidence.superseded.get(id);
      return by ? [{ kind: "evidence", evidenceId: id, sequence: by.sequence, at: by.at }] : [];
    }),
    ...facts
      .filter((f) => requirement.reads.includes(f.attribute))
      .map((f): Trigger => ({ kind: "fact", ...f })),
    ...changeTriggers(requirement, state),
  ]
    .filter((t) => t.sequence > since)
    .sort((a, b) => a.sequence - b.sequence);
}

/** A Requirement's `decide` Decisions, in sequence order since the state is (`ordered()`). */
const decisionsOn = (state: CaseState, id: string): Decision[] =>
  state.decisions.filter((d) => d.requirementId === id && d.kind === "decide");

/**
 * A Requirement's Decisions in force: those since its last reset that no `override-veto` set aside
 * (2). The Return Decision itself shares its reset's sequence and stays on the record.
 */
function inForce(state: CaseState, id: string, reset = lastReset(state, id)): Decision[] {
  const overridden = new Set(
    state.changes.flatMap((c) => (c.kind === "overridden" ? [c.decisionId] : [])),
  );
  return decisionsOn(state, id).filter((d) => d.sequence >= reset && !overridden.has(d.id));
}

/**
 * When a later reset on its Requirement superseded a Decision; undefined while none has. It reads
 * a Condition's Decision, which no override sets aside (DECISIONS.md, C5).
 */
export function supersededAt(state: CaseState, d: Decision): Date | undefined {
  const reset = lastReset(state, d.requirementId);
  return d.sequence < reset ? state.changes.find((c) => c.sequence === reset)?.at : undefined;
}

/** Which Decisions count, which are superseded, which are affected by impact (docs/case-model.md, Impact). */
export function analyzeDecisions(
  requirement: NormalizedRequirement,
  state: CaseState,
  evidence: EvidenceAnalysis,
  present: boolean,
  designated: string[],
): DecisionAnalysis {
  const reset = lastReset(state, requirement.id);
  const own = decisionsOn(state, requirement.id);
  const counted = present ? inForce(state, requirement.id, reset) : [];
  // The veto in force (docs/process-definition.md, Outcomes): a vetoed Requirement takes no
  // further Decision and no Return names it, so it is the latest veto unless overridden or reset.
  const veto = counted.findLast((d) => d.effect === "vetoes");
  const superseded = new Set(own.filter((d) => !counted.includes(d)).map((d) => d.id));
  const rule = requirement.satisfiedBy;
  const counts = (id: string) => !("all" in rule) || designated.includes(id);
  const affected = new Map<string, Trigger[]>();
  const deciders = new Set<string>();
  const placed = new Set<string>();
  for (const d of counted) {
    if (!isSatisfying(d.effect)) continue;
    const triggers = triggersFor(d, requirement, state, evidence);
    if (triggers.length > 0) affected.set(d.id, triggers);
    else if (counts(d.deciderId) && !placed.has(d.actorId) && !placed.has(d.deciderId)) {
      deciders.add(d.deciderId);
      placed.add(d.actorId).add(d.deciderId);
    }
  }
  const needed =
    "atLeast" in rule ? rule.atLeast : "all" in rule ? Math.max(1, designated.length) : 1;
  return {
    counted,
    superseded,
    affected,
    deciders,
    placed,
    needed,
    satisfied: deciders.size >= needed,
    lastReset: reset,
    ...(veto ? { veto } : {}),
  };
}

/** The counted Decisions that satisfy the Requirement and are not awaiting reconfirmation. */
export const satisfyingDecisions = (a: DecisionAnalysis): Decision[] =>
  a.counted.filter((d) => isSatisfying(d.effect) && !a.affected.has(d.id));

/**
 * What `barred` maps the case's submitter to, in place of a Requirement id: no saved definition
 * holds the null character, which PostgreSQL's jsonb refuses.
 */
export const SUBMITTED = "\u0000submitter";

/**
 * Deciders of the Decisions in force on the named Requirements, for separation of duties: the
 * Actor acted for and, on a Decision made on behalf (2), the delegate who made it; with
 * `submitter`, the person who submitted the case, mapped to `SUBMITTED`.
 */
export function decidersOf(
  state: CaseState,
  requirementIds: string[],
  submitter = false,
): Map<string, string> {
  const out = new Map<string, string>();
  if (submitter && state.submitterId) out.set(state.submitterId, SUBMITTED);
  for (const id of requirementIds) {
    for (const d of inForce(state, id)) {
      out.set(d.deciderId, id);
      out.set(d.actorId, id);
    }
  }
  return out;
}
