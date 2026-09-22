import { attributesRead, type NormalizedRequirement } from "../definition.ts";
import type { CaseState, Change, Decision } from "../state.ts";
import type { EvidenceAnalysis } from "./evidence.ts";

/** Which Decisions count, which are superseded, which are affected by impact (docs/case-model.md, Impact). */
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
  /** Distinct deciders among unaffected satisfying Decisions. */
  deciders: Set<string>;
  /** Distinct deciders among affected satisfying Decisions not already in `deciders`. */
  affectedDeciders: Set<string>;
  needed: number;
  satisfied: boolean;
  lastReset: number;
}

/**
 * The last change that supersedes earlier Decisions on the Requirement: a reopen, a Return it
 * received, a Return it made (the returning Requirement stays open), or a removal.
 */
export function lastReset(state: CaseState, requirementId: string): number {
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
export function latestReconfirm(state: CaseState, decisionId: string): Decision | undefined {
  let latest: Decision | undefined;
  for (const d of state.decisions) {
    if (
      d.kind === "reconfirm" &&
      d.reconfirmsDecisionId === decisionId &&
      (!latest || d.sequence > latest.sequence)
    ) {
      latest = d;
    }
  }
  return latest;
}

export const lastReconfirm = (state: CaseState, decisionId: string): number =>
  latestReconfirm(state, decisionId)?.sequence ?? 0;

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

export function triggersFor(
  decision: Decision,
  requirement: NormalizedRequirement,
  state: CaseState,
  evidence: EvidenceAnalysis,
): Trigger[] {
  const reconfirm = latestReconfirm(state, decision.id);
  const since = Math.max(decision.sequence, reconfirm?.sequence ?? 0);
  const out: Trigger[] = [];
  if (requirement.impact.onEvidenceSuperseded === "reconfirm") {
    // A reconfirmation affirmed the Decision against the Evidence it cites; that is what a later change must touch.
    for (const id of reconfirm ? reconfirm.evidenceIds : decision.evidenceIds) {
      const by = evidence.superseded.get(id);
      if (by && by.sequence > since)
        out.push({ kind: "evidence", evidenceId: id, sequence: by.sequence, at: by.at });
    }
  }
  if (requirement.impact.onFactChange === "reconfirm") {
    const read = attributesRead(requirement);
    for (const f of state.factChanges) {
      if (read.includes(f.attribute) && f.sequence > since) {
        out.push({ kind: "fact", attribute: f.attribute, sequence: f.sequence, at: f.at });
      }
    }
    for (const c of state.changes) {
      if (
        c.kind === "migrated" &&
        c.requirementIds.includes(requirement.id) &&
        c.sequence > since
      ) {
        out.push({ kind: "migration", sequence: c.sequence, at: c.at });
      }
    }
  }
  if (requirement.impact.onDependencyReopen === "reconfirm") {
    for (const c of state.changes) {
      if (
        (c.kind === "reopened" || c.kind === "returned") &&
        requirement.requirementDependencies.includes(c.requirementId) &&
        c.sequence > since
      ) {
        out.push({
          kind: "dependency",
          requirementId: c.requirementId,
          change: c,
          sequence: c.sequence,
          at: c.at,
        });
      }
    }
  }
  return out.sort((a, b) => a.sequence - b.sequence);
}

export function analyzeDecisions(
  requirement: NormalizedRequirement,
  state: CaseState,
  evidence: EvidenceAnalysis,
  present: boolean,
  barred: Set<string> = new Set(),
): DecisionAnalysis {
  const reset = lastReset(state, requirement.id);
  // The state is in sequence order (`ordered()`), so `own` is too.
  const own = state.decisions.filter(
    (d) => d.requirementId === requirement.id && d.kind === "decide",
  );
  // The Return Decision itself shares its reset's sequence and stays on the record; satisfying ones before it do not count.
  const counted = present
    ? own.filter((d) => d.sequence > reset || (d.sequence === reset && d.effect !== "satisfies"))
    : [];
  const superseded = new Set(own.filter((d) => !counted.includes(d)).map((d) => d.id));
  const affected = new Map<string, Trigger[]>();
  const deciders = new Set<string>();
  const affectedDeciders = new Set<string>();
  for (const d of counted) {
    if (d.effect !== "satisfies") continue;
    const triggers = triggersFor(d, requirement, state, evidence);
    if (triggers.length > 0) {
      affected.set(d.id, triggers);
      affectedDeciders.add(d.deciderId);
    } else {
      deciders.add(d.deciderId);
    }
  }
  for (const id of deciders) affectedDeciders.delete(id);
  const rule = requirement.satisfiedBy;
  const needed =
    "atLeast" in rule
      ? rule.atLeast
      : "all" in rule
        ? Math.max(
            1,
            (state.eligibility[requirement.id] ?? []).filter((id) => !barred.has(id)).length,
          )
        : 1;
  return {
    counted,
    superseded,
    affected,
    deciders,
    affectedDeciders,
    needed,
    satisfied: deciders.size >= needed,
    lastReset: reset,
  };
}

/** The counted Decisions that satisfy the Requirement and are not awaiting reconfirmation. */
export const satisfyingDecisions = (a: DecisionAnalysis): Decision[] =>
  a.counted.filter((d) => d.effect === "satisfies" && !a.affected.has(d.id));

/** Deciders of unsuperseded Decisions on the named Requirements, for separation of duties. */
export function decidersOf(state: CaseState, requirementIds: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of requirementIds) {
    const reset = lastReset(state, id);
    for (const d of state.decisions) {
      if (d.requirementId === id && d.kind === "decide" && d.sequence > reset)
        out.set(d.deciderId, id);
    }
  }
  return out;
}
