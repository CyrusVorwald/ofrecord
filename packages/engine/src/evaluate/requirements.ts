import type { ConditionSpec, RequirementStatus } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import {
  ALWAYS,
  addWorkingDays,
  endOfDay,
  localDay,
  nextWorkingDay,
  workingDaysHeld,
} from "../calendar.ts";
import { addCalendar, HOUR_MS, parseDay } from "../dates.ts";
import {
  type Normalized,
  type NormalizedRequirement,
  normalize,
  normalizeRequirement,
} from "../definition.ts";
import type { CaseState, Change, Reassignment } from "../state.ts";
import { isHeld, isPending, isWorkable } from "../status.ts";
import { applies } from "./applicability.ts";
import { withdrawCodeTasks } from "./code-tasks.ts";
import {
  type ConditionLink,
  conditionHolds,
  conditionLink,
  provideOf,
  withdrawConditions,
} from "./conditions.ts";
import { analyzeDecisions, type DecisionAnalysis, decidersOf } from "./decisions.ts";
import {
  analyzeEvidence,
  type EvidenceAnalysis,
  type RequirementEvidence,
  requirementEvidence,
} from "./evidence.ts";
import { type Pause, pausesOf } from "./pauses.ts";

/** Everything derived about one Requirement on one Case, before sentences. */
export interface RequirementAnalysis {
  id: string;
  spec: NormalizedRequirement;
  origin: "definition" | "added" | "condition";
  present: boolean;
  /** For a Requirement of a Condition (2): the Condition it belongs to. */
  condition?: ConditionLink;
  addedBy?: Change & { kind: "added" };
  removedBy?: Change & { kind: "removed" };
  applies: boolean;
  waiver?: Change & { kind: "waived" };
  decisions: DecisionAnalysis;
  /** Actors a separation-of-duties rule bars, with the Requirement they decided. */
  barred: Map<string, string>;
  /**
   * The reassignment in force: the latest since the Requirement was last reopened or removed, naming
   * only those still eligible; one that names none of them gives way to the policy. A Return keeps
   * it, since it says who is asked and a Return is the ordinary cycle.
   */
  reassignment?: Reassignment;
  /** Who may decide it now: the policy's eligible Actors, then those an escalation in force names. */
  eligible: string[];
  /** Who it asks: the reassignment's, else the policy's, then those the escalation adds. */
  asked: string[];
  evidence: RequirementEvidence;
  /** Status before dependencies are considered: never `blocked`. */
  baseStatus: RequirementStatus;
  status: RequirementStatus;
  blockedByRequirements: string[];
  blockedByMilestones: string[];
  pendingReturns: (Change & { kind: "returned" })[];
  dueAt?: Date;
  /** The day a deadline counted from a fact names, `YYYY-MM-DD`. */
  dueOn?: string;
  escalatesAt?: Date;
  /**
   * The pause in force (owner decision 2026-10-21): a Return it made waits on the other side, so its
   * deadline, counted from its opening, stops counting until what it returned is back.
   */
  paused?: Pause;
  /** Its opening day, while that holds it blocked before it has opened (2). */
  blockedUntil?: Date;
  overdue: boolean;
  /** Once `now` reaches `escalatesAt` while it is still to be worked: whom the escalation asks, and since when. */
  escalated?: { at: Date; actorIds: string[] };
  /** Those the fallback asks, because separation of duties left too few able to decide it. */
  fallback?: { actorIds: string[] };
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

/**
 * The end in force: the latest `ended` with no later `case_reopened` (docs/case-model.md, Case
 * lifecycle). Expects the changes in order; the service reads its stored history with it too.
 */
export function endOf<C extends { kind: string }>(
  changes: readonly C[],
): Extract<C, { kind: "ended" }> | undefined {
  const last = changes.findLast((c) => c.kind === "ended" || c.kind === "case_reopened");
  return last?.kind === "ended" ? (last as Extract<C, { kind: "ended" }>) : undefined;
}

/** Sorting every history-derived input once makes the evaluation independent of input order. */
export function ordered(state: CaseState): CaseState {
  const by = <T extends { sequence: number }>(list: T[], key: (x: T) => string) =>
    [...list].sort((a, b) => a.sequence - b.sequence || byCodeUnit(key(a), key(b)));
  return {
    ...state,
    evidence: by(state.evidence, (e) => e.id),
    decisions: by(state.decisions, (d) => d.id),
    changes: by(state.changes, (c) => ("requirementId" in c ? c.requirementId : "")),
    factChanges: by(state.factChanges, (f) => f.attribute),
    reassignments: by(state.reassignments, (r) => r.requirementId),
  };
}

type Base = Pick<
  RequirementAnalysis,
  "id" | "spec" | "origin" | "present" | "addedBy" | "removedBy" | "condition"
>;

/** A Condition's owner's takes a file of any type (`takesAnyType`), flagged where it is added. */
const flagged = (
  spec: NormalizedRequirement,
  id: string,
  condition: ConditionLink | undefined,
): NormalizedRequirement =>
  condition && id === provideOf(condition.id) ? { ...spec, takesAnyType: true } : spec;

/**
 * The Requirement set: definition Requirements that are not discretionary, plus additions, minus
 * removals. A Requirement added by command, even one the definition knows, has origin `added` and
 * blocks closure until it is done (docs/case-model.md, Commands); one a Condition added has origin
 * `condition` and blocks only what the Condition names (docs/process-definition.md, Conditions).
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function requirementSet(state: CaseState, n: Normalized): Map<string, Base> {
  const set = new Map<string, Base>();
  for (const r of n.requirements.values())
    if (!r.discretionary) set.set(r.id, { id: r.id, spec: r, origin: "definition", present: true });
  for (const c of state.changes) {
    if (c.kind === "added") {
      const spec = c.spec
        ? normalizeRequirement(c.spec, n.definition)
        : (n.requirements.get(c.requirementId) ?? null);
      if (!spec) continue;
      const condition = conditionLink(c, state);
      set.set(c.requirementId, {
        id: c.requirementId,
        spec: flagged(spec, c.requirementId, condition),
        origin: c.byMigration ? "definition" : condition ? "condition" : "added",
        present: true,
        addedBy: c,
        ...(condition ? { condition } : {}),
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
  | "status"
  | "blockedByRequirements"
  | "blockedByMilestones"
  | "pendingReturns"
  | "overdue"
  | "escalated"
  | "fallback"
  | "reassignment"
  | "eligible"
  | "asked"
>;

/** The waiver in force: the last one, unless a later reopen or Return lifted it. */
function waiverOf(state: CaseState, id: string, present: boolean) {
  const last = state.changes.findLast(
    (c): c is Change & { kind: "waived" } => c.kind === "waived" && c.requirementId === id,
  );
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
  if (a.decisions.veto) return "vetoed";
  if (a.decisions.satisfied) return "satisfied";
  if (a.decisions.affected.size > 0) return "needs_reconfirmation";
  return "open";
}

/**
 * Who is asked and may still decide: not holding a place already, as a delegate or as the Actor
 * acted for, and not barred by separation of duties, so no one is asked who would be refused.
 */
export const waitingOn = (a: RequirementAnalysis): string[] =>
  a.asked.filter((id) => !a.decisions.placed.has(id) && !a.barred.has(id));

/** When a Requirement opened at `openedAt` falls due under `deadlineHours` (docs/process-definition.md, Deadlines). */
export const dueAtOf = (openedAt: Date | undefined, deadlineHours: number | undefined) =>
  openedAt && deadlineHours ? new Date(openedAt.getTime() + deadlineHours * HOUR_MS) : undefined;

/** The day `from` counts from a date fact, at its midnight UTC; none while the fact is not set. */
function dayFrom(from: NormalizedRequirement["deadlineFrom"], state: CaseState) {
  const fact = from && parseDay(state.facts[from.fact]);
  return from && fact && addCalendar(fact, from.months ?? 0, from.days ?? 0, from.monthEnd);
}

/**
 * The day a Requirement's deadline falls on, when it is a day (docs/process-definition.md,
 * Deadlines): a date fact's plus its months and days, moved to the next working day under
 * `nextBusinessDay`, none while the fact is not set or before it opens and is not held; or the `deadlineBusinessDays`th working day
 * after the day it opened, in the calendar's zone.
 */
function dueDay(
  r: NormalizedRequirement,
  state: CaseState,
  openedAt: Date | undefined,
  held: boolean,
) {
  const calendar = state.calendar ?? ALWAYS;
  const from = r.deadlineFrom;
  if (from) {
    // Known once it opens, or while its opening day holds it (2).
    const day = openedAt || held ? dayFrom(from, state) : undefined;
    return day && from.nextBusinessDay ? nextWorkingDay(day, calendar) : day;
  }
  if (!openedAt || !r.deadlineBusinessDays) return undefined;
  return addWorkingDays(localDay(openedAt, calendar.timeZone), r.deadlineBusinessDays, calendar);
}

/**
 * The deadline of a Requirement that has opened (docs/process-definition.md, Deadlines): counted
 * from the opening in hours, or a day from a date fact or in working days, which falls due at the
 * midnight that ends it in the calendar's zone, UTC without one, none while the fact is not set;
 * with when its escalation is due. One counted from a fact is known while its opening day holds the
 * Requirement (2). One counted from the opening moves later by each pause that ended, in hours by
 * the time it lasted and in working days by the whole working days it held (`workingDaysHeld`), and
 * while a pause runs it says so; one from a fact is a day set outside the case and never pauses.
 */
function deadlineOf(
  r: NormalizedRequirement,
  state: CaseState,
  openedAt: Date | undefined,
  held: boolean,
  pauses: Pause[],
): Pick<RequirementAnalysis, "dueAt" | "dueOn" | "escalatesAt" | "paused"> {
  const calendar = state.calendar ?? ALWAYS;
  const counted = r.deadlineFrom ? [] : pauses;
  const ended = counted.filter((p) => p.until !== undefined);
  const running = counted.find((p) => p.until === undefined);
  const base = dueDay(r, state, openedAt, held);
  const day =
    base && ended.length
      ? addWorkingDays(
          base,
          ended.reduce((n, p) => n + workingDaysHeld(p.since, p.until as Date, calendar), 0),
          calendar,
        )
      : base;
  const hours = dueAtOf(openedAt, r.deadlineHours);
  const pausedMs = ended.reduce((n, p) => n + ((p.until as Date).getTime() - p.since.getTime()), 0);
  const dueAt = day ? endOfDay(day, calendar) : hours && new Date(hours.getTime() + pausedMs);
  if (!dueAt) return {};
  return {
    dueAt,
    ...(day ? { dueOn: day.toISOString().slice(0, 10) } : {}),
    ...(r.escalation
      ? { escalatesAt: new Date(dueAt.getTime() + r.escalation.afterHours * HOUR_MS) }
      : {}),
    ...(running ? { paused: running } : {}),
  };
}

/** The deadline of `a` counted with the pauses of its Returns (`pausesOf`). */
function pausedDeadline(
  a: Unblocked,
  state: CaseState,
  requirements: ReadonlyMap<string, Unblocked>,
  pending: (Change & { kind: "returned" })[],
) {
  const openedAt = state.openedAt[a.id];
  const pauses = pausesOf(a.id, state, requirements, pending, openedAt);
  return deadlineOf(a.spec, state, openedAt, a.blockedUntil !== undefined, pauses);
}

function analyzeUnblocked(
  base: Base,
  state: CaseState,
  evidence: EvidenceAnalysis,
  now: Date,
): Unblocked {
  const r = base.spec;
  const applicable = applies(r, state.facts);
  const barred = decidersOf(state, r.distinctFrom ?? [], r.distinctFromSubmitter);
  // Under `all`, every designated member is the policy's, eligible and not barred: an escalation
  // changes nothing else.
  const designated = (state.eligibility[r.id] ?? []).filter((id) => !barred.has(id));
  const decisions = analyzeDecisions(r, state, evidence, base.present, designated);
  const waiver = waiverOf(state, r.id, base.present);
  const openedAt = state.openedAt[r.id];
  const baseStatus = baseStatusOf(
    { present: base.present, applies: applicable, waiver, decisions },
    openedAt !== undefined,
  );
  // The opening is history (2): its day holds a pending Requirement only until it has opened.
  const opens = !openedAt && isPending(baseStatus) ? dayFrom(r.opensFrom, state) : undefined;
  const blockedUntil = opens && now.getTime() < opens.getTime() ? opens : undefined;
  return {
    ...base,
    applies: applicable,
    ...(waiver ? { waiver } : {}),
    decisions,
    barred,
    evidence: requirementEvidence(r, evidence, state),
    baseStatus,
    ...(blockedUntil ? { blockedUntil } : {}),
    ...deadlineOf(r, state, openedAt, blockedUntil !== undefined, []),
  };
}

/**
 * Milestones from base statuses; final Milestones also wait for added Requirements but a nudge (docs/case-model.md),
 * and a Milestone waits for each open Condition that blocks it, by its verifier's Requirement.
 */
function analyzeMilestones(
  n: Normalized,
  requirements: Map<string, Unblocked>,
): CaseAnalysis["milestones"] {
  const milestones = new Map<string, { reached: boolean; blockedBy: string[] }>();
  const all = [...requirements.values()];
  // A nudge asks someone to act and holds nothing (wave 4).
  const addedOpen = all.filter(
    (a) => a.origin === "added" && a.present && !isHeld(a.baseStatus) && a.spec.nudge !== true,
  );
  for (const m of n.milestones.values()) {
    const blockedBy = m.requires.filter((id) => !isHeld(requirements.get(id)?.baseStatus));
    const blocks = (b: ConditionSpec["blocks"]) =>
      "closure" in b ? !!m.final : b.milestone === m.id;
    const waits = [...(m.final ? addedOpen : []), ...all.filter((a) => conditionHolds(a, blocks))];
    for (const a of waits) if (!blockedBy.includes(a.id)) blockedBy.push(a.id);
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
  return state.changes.filter(
    (c): c is Change & { kind: "returned" } =>
      c.kind === "returned" &&
      c.byRequirementId === a.id &&
      c.sequence >= a.decisions.lastReset &&
      !isHeld(requirements.get(c.requirementId)?.baseStatus),
  );
}

/**
 * Who may decide Requirement `id` and whom it asks (docs/case-model.md, Evaluation): the policy's
 * eligible Actors, then, once its escalation is due, those the escalation names. The reassignment in
 * force asks only those still eligible, and naming none of them gives way to the policy. Escalation
 * adds people not already asked and changes nothing else (docs/process-definition.md, Deadlines).
 */
function whoMayDecide(id: string, state: CaseState, escalated: Date | undefined) {
  const escalation = escalated ? (state.escalationEligibility[id] ?? []) : [];
  const policy = state.eligibility[id] ?? [];
  const eligible = [...new Set([...policy, ...escalation])];
  return { eligible, ...asking(id, state, policy, escalation, eligible) };
}

/** Whom the reassignment in force, else the policy, asks, and whom the escalation adds. */
function asking(
  id: string,
  state: CaseState,
  policy: string[],
  escalation: string[],
  eligible: string[],
) {
  const reset = state.changes.findLast(
    (c) => (c.kind === "reopened" || c.kind === "removed") && c.requirementId === id,
  );
  const r = state.reassignments.findLast(
    (x) => x.requirementId === id && x.sequence > (reset?.sequence ?? 0),
  );
  const kept = r?.actorIds?.filter((x) => eligible.includes(x));
  const reassignment = kept?.length === 0 ? undefined : r && { ...r, actorIds: kept ?? null };
  const own = reassignment?.actorIds ?? policy;
  const added = escalation.filter((x) => !own.includes(x));
  return { reassignment, asked: [...own, ...added], added };
}

/** How many decisions a Requirement needs before it is satisfied; `all` asks for its own count. */
const needed = (r: NormalizedRequirement): number =>
  "atLeast" in r.satisfiedBy ? r.satisfiedBy.atLeast : 1;

/**
 * Whom the fallback adds (docs/process-definition.md, Separation of duties): when separation of
 * duties bars someone asked and leaves fewer able to decide than the Requirement needs, everyone the
 * fallback names who is not barred and not already asked, as Ramp routes a step whose submitter was
 * its only approver. Never under `all`, which verification refuses. Undefined when it adds no one.
 */
function fallbackOf(
  a: Unblocked,
  state: CaseState,
  asked: readonly string[],
): string[] | undefined {
  const r = a.spec;
  if (!r.fallback || "all" in r.satisfiedBy) return undefined;
  if (!asked.some((x) => a.barred.has(x))) return undefined;
  const able = asked.filter((x) => !a.barred.has(x));
  if (able.length >= needed(r)) return undefined;
  const added = (state.fallbackEligibility?.[a.id] ?? []).filter(
    (x) => !a.barred.has(x) && !asked.includes(x),
  );
  return added.length > 0 ? added : undefined;
}

/** What holds a pending Requirement besides its opening day: dependencies, Stage entry, pending Returns. */
function holdsOf(
  a: Unblocked,
  state: CaseState,
  requirements: Map<string, Unblocked>,
  milestones: CaseAnalysis["milestones"],
) {
  if (!isPending(a.baseStatus))
    return { pendingReturns: [], blockedByRequirements: [], blockedByMilestones: [] };
  const pendingReturns = pendingReturnsOf(a, state, requirements);
  // A dependency it returned is waited for as the Return, the more specific reason, and only so.
  const blockedByRequirements = a.spec.requirementDependencies.filter(
    (id) =>
      !isHeld(requirements.get(id)?.baseStatus) &&
      !pendingReturns.some((r) => r.requirementId === id),
  );
  const blockedByMilestones = a.spec.milestoneDependencies.filter(
    (id) => !(milestones.get(id)?.reached ?? true),
  );
  return { pendingReturns, blockedByRequirements, blockedByMilestones };
}

/** Blocked by what holds it. Blocking outranks needing reconfirmation. */
function analyzeBlocking(
  a: Unblocked,
  state: CaseState,
  now: Date,
  requirements: Map<string, Unblocked>,
  milestones: CaseAnalysis["milestones"],
  ended: boolean,
): RequirementAnalysis {
  const holds = holdsOf(a, state, requirements, milestones);
  const blocked = !!a.blockedUntil || Object.values(holds).some((held) => held.length > 0);
  const live = blocked ? "blocked" : a.baseStatus;
  // On a Case that ended, what was still to be worked ended with it; what was settled keeps its status.
  const status = ended && isWorkable(live) ? "ended" : live;
  // The deadline with its pauses, which end where the blocking ends; one shows while blocked.
  const { paused: running, ...timed } = pausedDeadline(
    a,
    state,
    requirements,
    holds.pendingReturns,
  );
  const rest = { ...a, ...timed };
  const paused = status === "blocked" ? running : undefined;
  // Neither overdue nor escalated before it opens (2), nor while its deadline is paused.
  const workable = isWorkable(status) && !a.blockedUntil && !paused;
  const due = rest.escalatesAt && workable && now.getTime() >= rest.escalatesAt.getTime();
  const { reassignment, added, ...who } = whoMayDecide(
    a.id,
    state,
    due ? rest.escalatesAt : undefined,
  );
  const fallback = fallbackOf(a, state, who.asked);
  return {
    ...rest,
    ...(paused ? { paused } : {}),
    ...(reassignment ? { reassignment } : {}),
    ...who,
    ...(fallback
      ? {
          eligible: [...who.eligible, ...fallback],
          asked: [...who.asked, ...fallback],
          fallback: { actorIds: fallback },
        }
      : {}),
    status,
    ...holds,
    overdue: rest.dueAt !== undefined && now.getTime() > rest.dueAt.getTime() && workable,
    ...(due && rest.escalatesAt ? { escalated: { at: rest.escalatesAt, actorIds: added } } : {}),
  };
}

/** The analysis of a Case under its own definition, the one every command and read starts from. */
export function analyze(input: CaseState, now: Date): CaseAnalysis {
  const n = normalize(input.definition);
  const state = ordered(input);
  const evidence = analyzeEvidence(state);
  const unblocked = new Map(
    [...requirementSet(state, n)].map(([id, base]) => [
      id,
      analyzeUnblocked(base, state, evidence, now),
    ]),
  );
  withdrawConditions(unblocked, state);
  withdrawCodeTasks(unblocked, state);
  const milestones = analyzeMilestones(n, unblocked);
  const ended = endOf(state.changes);
  const requirements = new Map(
    [...unblocked].map(([id, a]) => [
      id,
      analyzeBlocking(a, state, now, unblocked, milestones, ended !== undefined),
    ]),
  );
  const order = displayOrder(n, [...requirements.keys()]);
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
