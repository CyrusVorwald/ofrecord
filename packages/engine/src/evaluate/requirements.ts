import type { RequirementStatus, Test } from "@ofrecord/schemas";
import {
  type Normalized,
  type NormalizedRequirement,
  normalize,
  normalizeRequirement,
} from "../definition.ts";
import type { CaseState, Change } from "../state.ts";
import { isHeld, isPending, isWorkable } from "../status.ts";
import { byCodeUnit } from "../text.ts";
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

/** Sorting every history-derived input once makes the evaluation independent of input order. */
export function ordered(state: CaseState): CaseState {
  const bySequence = <T extends { sequence: number; id?: string }>(list: T[]) =>
    [...list].sort((a, b) => a.sequence - b.sequence || byCodeUnit(a.id ?? "", b.id ?? ""));
  const changeKey = (c: Change) => ("requirementId" in c ? c.requirementId : "");
  return {
    ...state,
    evidence: bySequence(state.evidence),
    decisions: bySequence(state.decisions),
    changes: [...state.changes].sort(
      (a, b) => a.sequence - b.sequence || byCodeUnit(changeKey(a), changeKey(b)),
    ),
    reassignments: [...state.reassignments].sort((a, b) => a.sequence - b.sequence),
    factChanges: [...state.factChanges].sort(
      (a, b) => a.sequence - b.sequence || byCodeUnit(a.attribute, b.attribute),
    ),
    policies: [...state.policies].sort(
      (a, b) =>
        byCodeUnit(a.slug, b.slug) ||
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
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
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

/** Requirement ids in display order: definition order, then additions in the order they came. */
const displayOrder = (n: Normalized, ids: string[]): string[] => [
  ...n.order.filter((id) => ids.includes(id)),
  ...ids.filter((id) => !n.order.includes(id)),
];

/** The display order of a Case's Requirements, for what needs no evaluation. */
export function requirementOrder(input: CaseState): string[] {
  const n = normalize(input.definition);
  return displayOrder(n, [...requirementSet(ordered(input), n).keys()]);
}

/** The analysis of one Requirement before dependencies are considered. */
type Unblocked = Omit<
  RequirementAnalysis,
  "status" | "blockedByRequirements" | "blockedByMilestones" | "pendingReturns" | "overdue"
>;

/** The waiver in force: the last one, unless a later reopen or Return lifted it. */
function waiverOf(state: CaseState, id: string, present: boolean) {
  const waivers = state.changes.filter(
    (c): c is Change & { kind: "waived" } => c.kind === "waived" && c.requirementId === id,
  );
  const last = waivers.at(-1);
  if (!present || !last) return undefined;
  const lifted = state.changes.some(
    (c) =>
      (c.kind === "reopened" || c.kind === "returned") &&
      c.requirementId === id &&
      c.sequence > last.sequence,
  );
  return lifted ? undefined : last;
}

/** The status before dependencies: never `blocked`. */
function baseStatusOf(
  a: {
    present: boolean;
    applies: boolean;
    waiver: Unblocked["waiver"] | undefined;
    decisions: DecisionAnalysis;
  },
  opened: boolean,
): RequirementStatus {
  if (!a.present) return "withdrawn";
  if (!a.applies) return opened ? "withdrawn" : "not_applicable";
  if (a.waiver) return "waived";
  if (a.decisions.satisfied) return "satisfied";
  if (a.decisions.affected.size > 0) return "needs_reconfirmation";
  return "open";
}

const dueAtOf = (openedAt: Date | undefined, deadlineHours: number | undefined) =>
  openedAt && deadlineHours ? new Date(openedAt.getTime() + deadlineHours * 3_600_000) : undefined;

function analyzeUnblocked(base: Base, state: CaseState, evidence: EvidenceAnalysis): Unblocked {
  const r = base.spec;
  const applicability = applies(r, state.facts);
  const barred = decidersOf(state, r.distinctFrom ?? []);
  const decisions = analyzeDecisions(r, state, evidence, base.present, new Set(barred.keys()));
  const waiver = waiverOf(state, r.id, base.present);
  const openedAt = state.openedAt[r.id];
  const baseStatus = baseStatusOf(
    { present: base.present, applies: applicability.applies, waiver, decisions },
    openedAt !== undefined,
  );
  const dueAt = dueAtOf(openedAt, r.deadlineHours);
  return {
    ...base,
    applies: applicability.applies,
    matchedTests: applicability.tests,
    ...(waiver ? { waiver } : {}),
    decisions,
    barred,
    evidence: requirementEvidence(r, evidence, state),
    baseStatus,
    ...(dueAt ? { dueAt } : {}),
  };
}

/** Milestones from base statuses; final Milestones also wait for added Requirements (docs/case-model.md). */
function analyzeMilestones(
  n: Normalized,
  requirements: Map<string, Unblocked>,
): CaseAnalysis["milestones"] {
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
  return milestones;
}

/** Returns this Requirement made whose targets are still open, since its last reset. */
function pendingReturnsOf(
  a: Unblocked,
  state: CaseState,
  requirements: Map<string, Unblocked>,
): (Change & { kind: "returned" })[] {
  return state.changes
    .filter(
      (c): c is Change & { kind: "returned" } =>
        c.kind === "returned" &&
        c.byRequirementId === a.id &&
        c.sequence >= a.decisions.lastReset &&
        !isHeld(requirements.get(c.requirementId)?.baseStatus),
    )
    .sort((x, y) => x.sequence - y.sequence || byCodeUnit(x.requirementId, y.requirementId));
}

/** Blocked: dependencies, Stage entry, pending Returns. Blocking outranks needing reconfirmation. */
function analyzeBlocking(
  a: Unblocked,
  state: CaseState,
  now: Date,
  requirements: Map<string, Unblocked>,
  milestones: CaseAnalysis["milestones"],
): RequirementAnalysis {
  const pending = isPending(a.baseStatus);
  const blockedByRequirements = pending
    ? a.spec.requirementDependencies.filter((id) => !isHeld(requirements.get(id)?.baseStatus))
    : [];
  const blockedByMilestones = pending
    ? a.spec.milestoneDependencies.filter((id) => !(milestones.get(id)?.reached ?? true))
    : [];
  const pendingReturns = pending ? pendingReturnsOf(a, state, requirements) : [];
  const blocked =
    blockedByRequirements.length > 0 || blockedByMilestones.length > 0 || pendingReturns.length > 0;
  const status = blocked ? "blocked" : a.baseStatus;
  return {
    ...a,
    status,
    blockedByRequirements,
    blockedByMilestones,
    pendingReturns,
    overdue: a.dueAt !== undefined && now.getTime() > a.dueAt.getTime() && isWorkable(status),
  };
}

function analyzeCase(input: CaseState, now: Date, n: Normalized): CaseAnalysis {
  const state = ordered(input);
  const evidence = analyzeEvidence(state);
  const unblocked = new Map<string, Unblocked>();
  for (const base of requirementSet(state, n).values()) {
    unblocked.set(base.id, analyzeUnblocked(base, state, evidence));
  }
  const milestones = analyzeMilestones(n, unblocked);
  const requirements = new Map<string, RequirementAnalysis>();
  for (const [id, a] of unblocked) {
    requirements.set(id, analyzeBlocking(a, state, now, unblocked, milestones));
  }
  const order = displayOrder(n, [...requirements.keys()]);
  const ended = state.changes
    .filter((c): c is Change & { kind: "ended" } => c.kind === "ended")
    .at(-1);
  return { normalized: n, evidence, requirements, order, milestones, ...(ended ? { ended } : {}) };
}

/**
 * Each Requirement's spec as the Case knows it, for what needs no evaluation: the spec it was added
 * or removed with, else its definition's.
 */
export function requirementSpecOf(
  input: CaseState,
): (id: string) => NormalizedRequirement | undefined {
  const n = normalize(input.definition);
  const set = requirementSet(ordered(input), n);
  return (id) => set.get(id)?.spec ?? n.requirements.get(id);
}

/** Each Requirement's name as the Case knows it, else the id. */
export function requirementNameOf(input: CaseState): (id: string) => string {
  const spec = requirementSpecOf(input);
  return (id) => spec(id)?.name ?? id;
}

/** The analysis of a Case under its own definition, the one every command and read starts from. */
export const analyze = (state: CaseState, now: Date): CaseAnalysis =>
  analyzeCase(state, now, normalize(state.definition));

/**
 * What the `case_requirements.status` column stores: `blocked` and `needs_reconfirmation` are
 * derived, so they store as `open` and `satisfied` (docs/case-model.md, Execution core).
 */
export function storedStatus(
  status: RequirementStatus,
): Exclude<RequirementStatus, "blocked" | "needs_reconfirmation"> {
  if (status === "blocked") return "open";
  if (status === "needs_reconfirmation") return "satisfied";
  return status;
}
