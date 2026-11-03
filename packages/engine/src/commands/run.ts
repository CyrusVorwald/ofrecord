import type {
  Authority,
  Difference,
  Enforcement,
  Evaluation,
  FinalState,
  HistoryChange,
  HistoryCommand,
  HistoryDetail,
  Refusal,
  RequirementStatus,
} from "@ofrecord/schemas";
import { sameInstant } from "../dates.ts";
import { difference } from "../difference.ts";
import { commandAuthority } from "../evaluate/actions.ts";
import { render } from "../evaluate/index.ts";
import { analyze, type CaseAnalysis, type RequirementAnalysis } from "../evaluate/requirements.ts";
import { activeStages, reachedMilestones } from "../milestones.ts";
import {
  type Assignment,
  assignments,
  type CaseEvent,
  events,
  reassignedRequirements,
} from "../projections.ts";
import type { Actor, CaseState, Change, Decision, EvidenceItem } from "../state.ts";
import { isActive, isPending, isWorkable } from "../status.ts";
import {
  type Applied,
  type Command,
  type CommandInput,
  type Context,
  endedRefusal,
  type Handler,
} from "./context.ts";
import { addEvidence, reevaluate, setFact } from "./data.ts";
import { decide, decideBlockedBy, reconfirm } from "./decide.ts";
import { closeCase, migrateCase, reopenCase } from "./lifecycle.ts";
import {
  addRequirement,
  overrideVeto,
  reassign,
  remind,
  removeRequirement,
  reopenRequirement,
  waiveRequirement,
} from "./requirements.ts";

const handlers: { [C in CommandInput["command"]]: Handler<Extract<CommandInput, { command: C }>> } =
  {
    decide,
    reconfirm,
    "add-evidence": addEvidence,
    "set-fact": setFact,
    reevaluate,
    "add-requirement": addRequirement,
    "remove-requirement": removeRequirement,
    "waive-requirement": waiveRequirement,
    "override-veto": overrideVeto,
    reassign,
    "reopen-requirement": reopenRequirement,
    "close-case": closeCase,
    "reopen-case": reopenCase,
    "migrate-case": migrateCase,
    remind,
  };

/** The history row fields the engine determines (docs/data-model.md, case_history). */
export interface HistoryEntry {
  command: HistoryCommand;
  requirementId?: string;
  decisionId?: string;
  evidenceId?: string;
  authority: Authority;
  /**
   * The Actor a delegate decided for (2), or the Member an App started the Case for (X-S8), which
   * `case_history.on_behalf_of_actor_id` records.
   */
  onBehalfOf?: string;
  reason?: string;
  enforcement?: Enforcement;
  requirementStatusesBefore: Record<string, RequirementStatus>;
  requirementStatusesAfter: Record<string, RequirementStatus>;
  milestonesBefore: string[];
  milestonesAfter: string[];
  /** The Stages active after the command (`activeStages`), which `case_history.stages_after` records. */
  stagesAfter: string[];
  evidenceIds: string[];
  policyVersionIds: string[];
  /** What the state needs on reload: the changes this command recorded and the rest of `HistoryDetail`. */
  detail: HistoryDetail;
}

/** A wake-up call the service schedules: when a deadline falls due, an escalation is due, or a Requirement opens (2). */
interface Timer {
  requirementId: string;
  kind: "due" | "escalate" | "opens";
  at: Date;
}

type Deadline = Pick<RequirementAnalysis, "dueAt" | "dueOn">;
const deadlineDetail = (d: Deadline | undefined) => ({
  due_at: d?.dueAt?.toISOString() ?? null,
  ...(d?.dueOn ? { due_on: d.dueOn } : {}),
});

/** A wake-up call for an instant that is new or moved, or none. */
const newTimer = (requirementId: string, kind: Timer["kind"], at?: Date, was?: Date): Timer[] =>
  at && !sameInstant(was, at) ? [{ requirementId, kind, at }] : [];

/**
 * What a command did to deadlines (docs/process-definition.md, Deadlines): the deadline of each
 * Requirement it set or moved, with the one it had when the Requirement had opened before it, and
 * the wake-up calls its new instants need, and one for each Requirement it made overdue or holds
 * until a new opening day. A Requirement opening now sets its deadline; it moves none.
 */
function deadlineChanges(
  before: CaseAnalysis | undefined,
  after: CaseAnalysis,
  openedBefore: Record<string, Date>,
): { deadlines: NonNullable<HistoryDetail["deadlines"]>; timers: Timer[] } {
  const deadlines: NonNullable<HistoryDetail["deadlines"]> = [];
  const timers: Timer[] = [];
  for (const id of after.order) {
    const a = after.requirements.get(id) as RequirementAnalysis;
    const b = before?.requirements.get(id);
    timers.push(
      ...newTimer(id, "escalate", a.escalatesAt, b?.escalatesAt),
      ...newTimer(id, "opens", a.blockedUntil, b?.blockedUntil),
    );
    const moved = !sameInstant(b?.dueAt, a.dueAt);
    if (a.dueAt && (moved || (a.overdue && !b?.overdue)))
      timers.push({ requirementId: id, kind: "due", at: a.dueAt });
    if (!moved) continue;
    deadlines.push({
      requirement_id: id,
      ...deadlineDetail(a),
      ...(openedBefore[id] ? { was: deadlineDetail(b) } : {}),
    });
  }
  return { deadlines, timers };
}

interface Preview {
  ok: true;
  before: Evaluation;
  after: Evaluation;
  difference: Difference;
}

interface Opened {
  requirementId: string;
  at: Date;
}

interface Ended {
  state: FinalState;
  reason?: string;
}

/**
 * What the service persists after a command or a start: the new state, the history entry, and the
 * projections.
 */
export interface Result extends Preview {
  state: CaseState;
  entry: HistoryEntry;
  decision?: Decision;
  evidence?: EvidenceItem;
  supersedesEvidenceId?: string;
  supersededDecisionIds: string[];
  ended?: Ended;
  assignments: Assignment[];
  /** The Requirements a `reassign` moved to other Actors. */
  reassigned: string[];
  events: CaseEvent[];
  /** The wake-up calls the deadlines this command set or moved need. */
  timers: Timer[];
  /**
   * False for a `reevaluate`, `reassign` or `migrate-case` that changed nothing, the Milestones
   * reached and the Stages active included; the service then writes no history row.
   */
  changed: boolean;
}

type Refused = { ok: false; refusal: Refusal };

const statuses = (e: Evaluation): Record<string, RequirementStatus> =>
  Object.fromEntries(e.requirements.map((r) => [r.id, r.status]));

/** How `case_history.command` spells each command: the registry name with underscores. */
export const historyCommand = (command: Command | "start-case"): HistoryCommand =>
  command.replaceAll("-", "_") as HistoryCommand;

/** A JSON-safe copy of a change for the history row's detail column. */
const serializeChange = (c: Change): HistoryChange => ({ ...c, at: c.at.toISOString() });

function context<I extends CommandInput>(
  state: CaseState,
  input: I,
  actor: Actor,
  now: Date,
): Context<I> {
  return {
    state,
    analysis: analyze(state, now),
    actor,
    input,
    now,
    sequence: state.lastSequence + 1,
  };
}

/** What refuses any command before its own check: the Case's end, then the command's authority. */
function caseRefusal(ctx: Context): Refusal | null {
  const ended = ctx.input.command === "reopen-case" ? null : endedRefusal(ctx.state, ctx.analysis);
  return ended ?? commandAuthority(ctx, ctx.input.command);
}

function check(ctx: Context): Refusal | null {
  return caseRefusal(ctx) ?? (handlers[ctx.input.command] as Handler).check(ctx);
}

/**
 * Why `actor` may not decide `requirementId` now, whichever Outcome they would choose, as `decide`
 * checks it, in its order: the Case's end, the command's authority, the Requirement, who may decide
 * it, and its state; null when they may (quality J-4). An emailed page says it in place of the
 * decision, so nothing is tried with a made-up Outcome or reason.
 */
export function decideBlocker(
  state: CaseState,
  requirementId: string,
  actor: Actor,
  now: Date,
): Refusal | null {
  const input = { command: "decide" as const, requirementId, decisionId: "", outcome: "" };
  const ctx = context(state, input, actor, now);
  return caseRefusal(ctx) ?? decideBlockedBy(ctx);
}

/**
 * Opening: the first time a Requirement is present, applicable, and still to be worked, and its
 * opening day (2) has come, it opens now; one waived before its day has not opened. Only
 * `reopen-requirement` resets an opened Requirement (docs/process-definition.md, Deadlines).
 */
function openRequirements(
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
): { state: CaseState; opened: Opened[] } {
  const opened: Opened[] = [];
  const openedAt = { ...state.openedAt };
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    if (!isActive(a) || !isPending(a.baseStatus) || a.blockedUntil) continue;
    if (openedAt[id] === undefined) {
      openedAt[id] = now;
      opened.push({ requirementId: id, at: now });
    }
  }
  return { state: { ...state, openedAt }, opened };
}

/** The final Milestones an analysis finds reached. */
const finalReached = (analysis: CaseAnalysis) =>
  [...analysis.normalized.milestones.values()].filter(
    (m) => m.final && analysis.milestones.get(m.id)?.reached,
  );

/** A final Milestone reached and nothing open, blocked, or awaiting reconfirmation. */
const settled = (analysis: CaseAnalysis): boolean =>
  finalReached(analysis).length > 0 &&
  ![...analysis.requirements.values()].some((r) => isWorkable(r.status));

/**
 * The end of a Case, recorded by the command that caused it: an explicit close, a rejection, a
 * final Milestone reached that was not reached `before` the command, or, after a reopening, a
 * command that settles it (docs/case-model.md, Case lifecycle). Returns the state with the ending
 * recorded and the change, if any.
 */
function recordEnding(
  state: CaseState,
  analysis: CaseAnalysis,
  before: CaseAnalysis | undefined,
  applied: { changes: Change[]; rejects: boolean },
  actor: Actor,
  sequence: number,
  now: Date,
): { state: CaseState; ended?: Change & { kind: "ended" }; recorded: boolean } {
  const explicit = applied.changes.find((c): c is Change & { kind: "ended" } => c.kind === "ended");
  if (explicit) return { state, ended: explicit, recorded: false };
  const reached = finalReached(analysis);
  const was = before ? finalReached(before).map((m) => m.id) : [];
  const settles = !(before && settled(before)) && settled(analysis);
  const milestone = reached.find((m) => !was.includes(m.id)) ?? (settles ? reached[0] : undefined);
  const end = applied.rejects ? "rejected" : milestone?.final;
  if (!end) return { state, recorded: false };
  const ended: Change & { kind: "ended" } = {
    kind: "ended",
    state: end,
    by: actor.id,
    sequence,
    at: now,
  };
  return { state: { ...state, changes: [...state.changes, ended] }, ended, recorded: true };
}

const asEnded = (change: Change & { kind: "ended" }): Ended => ({
  state: change.state,
  ...(change.reason ? { reason: change.reason } : {}),
});

/** The evaluation, for `reader` when given, and the desired Assignments of a state. */
const projectionSet = (analysis: CaseAnalysis, state: CaseState, now: Date, reader?: string) => ({
  evaluation: render(analysis, state, now, undefined, reader),
  assignments: assignments(analysis),
});

/** The before-and-after columns of a history row. */
const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** Whether the Milestones reached or the Stages active differ after a command. */
const progressed = (before: Evaluation, after: Evaluation) =>
  !sameIds(reachedMilestones(before), reachedMilestones(after)) ||
  !sameIds(activeStages(before), activeStages(after));

const transition = (before: Evaluation, after: Evaluation) => ({
  requirementStatusesBefore: statuses(before),
  requirementStatusesAfter: statuses(after),
  milestonesBefore: reachedMilestones(before),
  milestonesAfter: reachedMilestones(after),
  stagesAfter: activeStages(after),
});

/** What the history row's detail records of an applied command. */
const historyDetail = (
  a: Applied,
  changes: Change[],
  opened: Opened[],
  diff: Difference,
  deadlines: HistoryDetail["deadlines"] = [],
): HistoryDetail => ({
  changes: changes.map(serializeChange),
  ...(opened.length
    ? { opened: opened.map((o) => ({ requirement_id: o.requirementId, at: o.at.toISOString() })) }
    : {}),
  ...(deadlines.length ? { deadlines } : {}),
  ...(a.reassignment ? { reassignment: { actor_ids: a.reassignment.actorIds } } : {}),
  ...(a.reminded ? { reminded: { actor_ids: a.reminded.actorIds, roles: a.reminded.roles } } : {}),
  ...(a.changedAttributes ? { changed_attributes: a.changedAttributes } : {}),
  ...(a.migration ? { migration: { ...a.migration, difference: diff } } : {}),
  ...(a.checks ? { checks: a.checks } : {}),
  ...(a.calendar ? { calendar: a.calendar } : {}),
  ...(a.uninstalled
    ? { uninstalled: { actor_id: a.uninstalled.actorId, app: a.uninstalled.name } }
    : {}),
  ...(a.separationBypassed
    ? { separation_bypassed: { requirement_id: a.separationBypassed.requirementId } }
    : {}),
});

/**
 * Runs the command on a copy and reports what it would change, read for the actor, whom the
 * explanations and the difference call "you"; nothing is written.
 */
export function preview(
  state: CaseState,
  input: CommandInput,
  actor: Actor,
  now: Date,
): Preview | Refused {
  const result = run(state, input, actor, now, actor.id);
  if (!result.ok) return result;
  const { before, after, difference } = result;
  return { ok: true, before, after, difference };
}

/**
 * Checks and applies a command, then settles it. The evaluations are read for `reader` when given,
 * as a preview is; what the service persists names everyone.
 */
export function run(
  state: CaseState,
  input: CommandInput,
  actor: Actor,
  now: Date,
  reader?: string,
): Result | Refused {
  const ctx = context(state, input, actor, now);
  const refusal = check(ctx);
  if (refusal) return { ok: false, refusal };
  const before = { analysis: ctx.analysis, ...projectionSet(ctx.analysis, state, now, reader) };
  const a = (handlers[input.command] as Handler).apply(ctx);
  // Only `reopen-requirement` opens again a Requirement that had opened.
  const reopened = input.command === "reopen-requirement" ? input.requirementId : undefined;
  return settle(input.command, { ...before, openedAt: state.openedAt }, a, {
    actor,
    sequence: ctx.sequence,
    now,
    reader,
    reopened,
  });
}

/** Where a command starts from: an empty Case, with no analysis, for a start. */
interface Before {
  analysis?: CaseAnalysis;
  openedAt: Record<string, Date>;
  evaluation: Evaluation;
  assignments: Assignment[];
}

/** The history row of an applied command or a start. */
const historyEntry = (
  command: Command | "start-case",
  a: Applied,
  columns: ReturnType<typeof transition>,
  detail: HistoryDetail,
): HistoryEntry => ({
  command: historyCommand(command),
  ...(a.requirementId ? { requirementId: a.requirementId } : {}),
  ...(a.decision ? { decisionId: a.decision.id } : {}),
  ...(a.evidence ? { evidenceId: a.evidence.id } : {}),
  authority: a.authority,
  ...(a.decision && a.decision.deciderId !== a.decision.actorId
    ? { onBehalfOf: a.decision.deciderId }
    : {}),
  ...(a.reason ? { reason: a.reason } : {}),
  ...(a.enforcement ? { enforcement: a.enforcement } : {}),
  ...columns,
  evidenceIds: a.decision?.evidenceIds ?? (a.evidence ? [a.evidence.id] : []),
  policyVersionIds: a.decision?.policyVersionIds ?? [],
  detail,
});

/**
 * Settles opening and ending after an applied command or a start, and derives everything the
 * service persists, against `before`.
 */
function settle(
  command: Command | "start-case",
  before: Before,
  a: Applied,
  at: {
    actor: Actor;
    sequence: number;
    now: Date;
    reader?: string | undefined;
    reopened?: string | undefined;
  },
): Result {
  const { now } = at;
  const recorded = a.changes ?? [];
  const afterApply = analyze(a.state, now);
  const opening = openRequirements(a.state, afterApply, now);
  // One that had opened opens again now; one that had not opens as any Requirement does, by its day.
  if (at.reopened && before.openedAt[at.reopened])
    opening.opened.push({ requirementId: at.reopened, at: now });
  const ending = recordEnding(
    opening.state,
    afterApply,
    before.analysis,
    { changes: recorded, rejects: a.rejects ?? false },
    at.actor,
    at.sequence,
    now,
  );
  const next = ending.state;
  const changes = ending.recorded && ending.ended ? [...recorded, ending.ended] : recorded;
  const final = analyze(next, now);
  const after = projectionSet(final, next, now, at.reader);
  const diff = difference(before.evaluation, after.evaluation, a.notes);
  const moved = deadlineChanges(before.analysis, final, before.openedAt);
  const detail = historyDetail(a, changes, opening.opened, diff, moved.deadlines);
  const entry = historyEntry(command, a, transition(before.evaluation, after.evaluation), detail);
  return {
    ok: true,
    state: next,
    before: before.evaluation,
    after: after.evaluation,
    difference: diff,
    entry,
    ...(a.decision ? { decision: a.decision } : {}),
    ...(a.evidence ? { evidence: a.evidence } : {}),
    ...(a.supersedesEvidenceId ? { supersedesEvidenceId: a.supersedesEvidenceId } : {}),
    supersededDecisionIds: a.supersededDecisionIds ?? [],
    ...(ending.ended ? { ended: asEnded(ending.ended) } : {}),
    assignments: after.assignments,
    reassigned: a.reassignment ? reassignedRequirements(before.assignments, after.assignments) : [],
    events: events(before.evaluation, after.evaluation),
    timers: moved.timers,
    // Ending a Case or opening a Requirement is always worth recording, even from a re-evaluation
    // that changed nothing else: the `opens` timer's re-evaluation records the opening (2). So is a
    // Milestone reached or lost or a Stage entered or left, as by a version that changes only them,
    // so the history and every read as of an instant show it (PR 6 review, N3).
    changed:
      (a.changed ?? true) ||
      ending.recorded ||
      opening.opened.length > 0 ||
      progressed(before.evaluation, after.evaluation),
  };
}

type StartInput = Pick<
  CaseState,
  | "definition"
  | "facts"
  | "policies"
  | "eligibility"
  | "plannable"
  | "escalationEligibility"
  | "names"
  | "calendar"
> & {
  intake: { formId: string; formResponseId: string; evidenceId: string };
  /**
   * The Member an App files the Case for (wave 5 exploratory X-S8): its starter and submitter, whom
   * the start's history entry names as acted for.
   */
  requestedFor?: string | null;
};

/** The evaluation of a Case that does not exist yet: what `start-case` is compared against. */
export const emptyEvaluation: Evaluation = {
  requirements: [],
  stages: [],
  milestones: [],
  blockers: [],
  headline: null,
  waitingOnYou: [],
  actions: [],
};

/**
 * `start-case`: the initial Requirement set, the intake response as Evidence, and the first
 * evaluation, compared against the empty one as a command's are, read for `reader` when given.
 */
export function startCase(input: StartInput, actor: Actor, now: Date, reader?: string): Result {
  const evidence: EvidenceItem = {
    id: input.intake.evidenceId,
    sequence: 1,
    at: now,
    kind: "form_response",
    formId: input.intake.formId,
    formResponseId: input.intake.formResponseId,
  };
  const { intake: _, requestedFor, ...given } = input;
  const state: CaseState = {
    ...given,
    factChanges: [],
    evidence: [evidence],
    decisions: [],
    changes: [],
    reassignments: [],
    openedAt: {},
    delegations: [],
    lastSequence: 1,
    // Its starter submits it (docs/process-definition.md, `distinctFromSubmitter`): the Member an
    // App filed it for, else the Actor starting it, as a reload reads it.
    submitterId: requestedFor ?? actor.id,
  };
  // A Case whose final Milestone needs nothing at all ends as it starts; the end is recorded here.
  const started = settle(
    "start-case",
    { openedAt: {}, evaluation: emptyEvaluation, assignments: [] },
    { state, authority: "project.write", evidence },
    { actor, sequence: 1, now, reader },
  );
  // Diffed against an empty Case every Requirement and unentered Stage looks changed; a start
  // reports only the Stages it enters, the Milestones, and an end.
  return {
    ...started,
    ...(requestedFor && requestedFor !== actor.id
      ? { entry: { ...started.entry, onBehalfOf: requestedFor } }
      : {}),
    events: started.events.filter(
      (e) =>
        e.type !== "case.requirement_changed" &&
        !(e.type === "case.stage_changed" && e.payload.status === "not_entered"),
    ),
  };
}

export type { CommandInput };
