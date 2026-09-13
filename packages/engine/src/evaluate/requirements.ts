import type { RequirementStatus, Test } from "@ofrecord/schemas";
import {
  type Normalized,
  type NormalizedRequirement,
  normalizeRequirement,
} from "../definition.ts";
import type { CaseState, Change } from "../state.ts";
import { applies } from "./applicability.ts";
import { analyzeDecisions, type DecisionAnalysis, decidersOf } from "./decisions.ts";
import {
  analyzeEvidence,
  type EvidenceAnalysis,
  type RequirementEvidence,
  requirementEvidence,
} from "./evidence.ts";

/** Everything derived about one Requirement on one Case, before sentences. */
export interface RequirementAnalysis {
  id: string;
  spec: NormalizedRequirement;
  origin: "definition" | "added";
  present: boolean;
  addedBy?: Change & { kind: "added" };
  removedBy?: Change & { kind: "removed" };
  applies: boolean;
  matchedTests: Test[];
  waiver?: Change & { kind: "waived" };
  decisions: DecisionAnalysis;
  /** Actors a separation-of-duties rule bars, with the Requirement they decided. */
  barred: Map<string, string>;
  evidence: RequirementEvidence;
  /** Status before dependencies are considered: never `blocked`. */
  baseStatus: RequirementStatus;
  status: RequirementStatus;
  blockedByRequirements: string[];
  blockedByMilestones: string[];
  pendingReturns: (Change & { kind: "returned" })[];
  dueAt?: Date;
  overdue: boolean;
}

export interface CaseAnalysis {
  normalized: Normalized;
  evidence: EvidenceAnalysis;
  requirements: Map<string, RequirementAnalysis>;
  /** Requirement ids in display order: definition order, then additions in order. */
  order: string[];
  milestones: Map<string, { reached: boolean; blockedBy: string[] }>;
  ended?: Change & { kind: "ended" };
}

/** A Requirement holds, for a dependency or a Milestone, when nothing remains to be done on it. */
export const isHeld = (status: RequirementStatus | undefined): boolean =>
  status === undefined ||
  status === "satisfied" ||
  status === "waived" ||
  status === "not_applicable" ||
  status === "withdrawn";

/** Sorting every history-derived input once makes the evaluation independent of input order. */
export function ordered(state: CaseState): CaseState {
  const bySequence = <T extends { sequence: number; id?: string }>(list: T[]) =>
    [...list].sort((a, b) => a.sequence - b.sequence || (a.id ?? "").localeCompare(b.id ?? ""));
  const changeKey = (c: Change) => ("requirementId" in c ? c.requirementId : "");
  return {
    ...state,
    evidence: bySequence(state.evidence),
    decisions: bySequence(state.decisions),
    changes: [...state.changes].sort(
      (a, b) => a.sequence - b.sequence || changeKey(a).localeCompare(changeKey(b)),
    ),
    reassignments: [...state.reassignments].sort((a, b) => a.sequence - b.sequence),
    factChanges: [...state.factChanges].sort(
      (a, b) => a.sequence - b.sequence || a.attribute.localeCompare(b.attribute),
    ),
    policies: [...state.policies].sort(
      (a, b) =>
        a.slug.localeCompare(b.slug) ||
        b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
        b.versionNumber - a.versionNumber,
    ),
  };
}

type Base = Pick<
  RequirementAnalysis,
  "id" | "spec" | "origin" | "present" | "addedBy" | "removedBy"
>;

/**
 * The Requirement set: definition Requirements that are not discretionary, plus additions, minus
 * removals. A Requirement added by command, even one the definition knows, has origin `added` and
 * blocks closure until it is done (docs/case-model.md, Commands).
 */
function requirementSet(state: CaseState, n: Normalized): Map<string, Base> {
  const set = new Map<string, Base>();
  for (const r of n.requirements.values()) {
    if (!r.discretionary) set.set(r.id, { id: r.id, spec: r, origin: "definition", present: true });
  }
  for (const c of state.changes) {
    if (c.kind === "added") {
      const spec = c.spec
        ? normalizeRequirement(c.spec, n.definition)
        : (n.requirements.get(c.requirementId) ?? null);
      if (!spec) continue;
      set.set(c.requirementId, {
        id: c.requirementId,
        spec,
        origin: c.byMigration ? "definition" : "added",
        present: true,
        addedBy: c,
      });
    } else if (c.kind === "removed") {
      const existing = set.get(c.requirementId);
      if (existing) set.set(c.requirementId, { ...existing, present: false, removedBy: c });
      else if (c.spec) {
        // Removed by a migration to a version that no longer defines it; the snapshot keeps it in the record.
        set.set(c.requirementId, {
          id: c.requirementId,
          spec: normalizeRequirement(c.spec, n.definition),
          origin: "definition",
          present: false,
          removedBy: c,
        });
      }
    }
  }
  return set;
}

export function analyzeCase(input: CaseState, now: Date, n: Normalized): CaseAnalysis {
  const state = ordered(input);
  const evidence = analyzeEvidence(state);
  const set = requirementSet(state, n);
  const requirements = new Map<string, RequirementAnalysis>();
  for (const base of set.values()) {
    const r = base.spec;
    const applicability = applies(r, state.facts);
    const barred = decidersOf(state, r.distinctFrom ?? []);
    const decisions = analyzeDecisions(r, state, evidence, base.present, new Set(barred.keys()));
    const waivers = state.changes.filter(
      (c): c is Change & { kind: "waived" } => c.kind === "waived" && c.requirementId === r.id,
    );
    const lastWaiver = waivers.at(-1);
    const liftedBy = state.changes.find(
      (c) =>
        (c.kind === "reopened" || c.kind === "returned") &&
        c.requirementId === r.id &&
        lastWaiver !== undefined &&
        c.sequence > lastWaiver.sequence,
    );
    const waiver = base.present && lastWaiver && !liftedBy ? lastWaiver : undefined;
    const openedAt = state.openedAt[r.id];
    let baseStatus: RequirementStatus;
    if (!base.present) baseStatus = "withdrawn";
    else if (!applicability.applies) baseStatus = openedAt ? "withdrawn" : "not_applicable";
    else if (waiver) baseStatus = "waived";
    else if (decisions.satisfied) baseStatus = "satisfied";
    else if (decisions.affected.size > 0) baseStatus = "needs_reconfirmation";
    else baseStatus = "open";
    const dueAt =
      openedAt && r.deadlineHours
        ? new Date(openedAt.getTime() + r.deadlineHours * 3_600_000)
        : undefined;
    requirements.set(r.id, {
      ...base,
      applies: applicability.applies,
      matchedTests: applicability.tests,
      ...(waiver ? { waiver } : {}),
      decisions,
      barred,
      evidence: requirementEvidence(r, evidence, state),
      baseStatus,
      status: baseStatus,
      blockedByRequirements: [],
      blockedByMilestones: [],
      pendingReturns: [],
      ...(dueAt ? { dueAt } : {}),
      overdue: false,
    });
  }

  // Milestones from base statuses; final Milestones also wait for added Requirements (docs/case-model.md).
  const milestones = new Map<string, { reached: boolean; blockedBy: string[] }>();
  const addedOpen = [...requirements.values()].filter(
    (a) => a.origin === "added" && a.present && !isHeld(a.baseStatus),
  );
  for (const m of n.milestones.values()) {
    const blockedBy = m.requires.filter((id) => {
      const a = requirements.get(id);
      return a !== undefined && !isHeld(a.baseStatus);
    });
    if (m.final) for (const a of addedOpen) if (!blockedBy.includes(a.id)) blockedBy.push(a.id);
    milestones.set(m.id, { reached: blockedBy.length === 0, blockedBy });
  }

  // Blocked: dependencies, Stage entry, pending Returns. Blocking outranks needing reconfirmation.
  for (const a of requirements.values()) {
    if (a.baseStatus !== "open" && a.baseStatus !== "needs_reconfirmation") continue;
    a.blockedByRequirements = a.spec.requirementDependencies.filter(
      (id) => !isHeld(requirements.get(id)?.baseStatus),
    );
    a.blockedByMilestones = a.spec.milestoneDependencies.filter(
      (id) => !(milestones.get(id)?.reached ?? true),
    );
    a.pendingReturns = state.changes
      .filter(
        (c): c is Change & { kind: "returned" } =>
          c.kind === "returned" &&
          c.byRequirementId === a.id &&
          c.sequence >= a.decisions.lastReset &&
          !isHeld(requirements.get(c.requirementId)?.baseStatus),
      )
      .sort((x, y) => x.sequence - y.sequence || x.requirementId.localeCompare(y.requirementId));
    if (a.blockedByRequirements.length || a.blockedByMilestones.length || a.pendingReturns.length) {
      a.status = "blocked";
    }
  }
  for (const a of requirements.values()) {
    a.overdue =
      a.dueAt !== undefined &&
      now.getTime() > a.dueAt.getTime() &&
      (a.status === "open" || a.status === "blocked" || a.status === "needs_reconfirmation");
  }

  const order = [
    ...n.order.filter((id) => requirements.has(id)),
    ...[...requirements.keys()].filter((id) => !n.order.includes(id)),
  ];
  const ended = [...state.changes]
    .filter((c): c is Change & { kind: "ended" } => c.kind === "ended")
    .sort((a, b) => b.sequence - a.sequence)[0];
  return { normalized: n, evidence, requirements, order, milestones, ...(ended ? { ended } : {}) };
}

/**
 * What the `case_requirements.status` column stores: `blocked` and `needs_reconfirmation` are
 * derived, so they store as `open` and `satisfied` (docs/case-model.md, Execution core).
 */
export function storedStatus(
  status: RequirementStatus,
): "not_applicable" | "open" | "satisfied" | "waived" | "vetoed" | "withdrawn" {
  if (status === "blocked") return "open";
  if (status === "needs_reconfirmation") return "satisfied";
  return status;
}
