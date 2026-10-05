import type {
  Authority,
  Difference,
  Enforcement,
  Evaluation,
  FinalState,
  HistoryChange,
  HistoryCommand,
  HistoryDetail,
  ProcessDefinition,
  Refusal,
  RequirementStatus,
} from "@ofrecord/schemas";
import { difference } from "../difference.ts";
import { isJudgement } from "../evaluate/actions.ts";
import { analyze, type CaseAnalysis, render } from "../evaluate/index.ts";
import { reachedMilestones } from "../milestones.ts";
import {
  type Assignment,
  assignments,
  type CaseEvent,
  events,
  reassignedRequirements,
} from "../projections.ts";
import { refusals } from "../refusals.ts";
import type {
  Actor,
  CaseState,
  Change,
  Decision,
  EvidenceItem,
  Fact,
  Names,
  PolicyVersion,
} from "../state.ts";
import { isActive } from "../status.ts";
import type { Applied, Command, CommandInput, Context, Handler } from "./context.ts";
import { addEvidence, reevaluate, setFact } from "./data.ts";
import { decide, reconfirm } from "./decide.ts";
import { closeCase, migrateCase } from "./lifecycle.ts";
import {
  addRequirement,
  reassign,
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
    reassign,
    "reopen-requirement": reopenRequirement,
    "close-case": closeCase,
    "migrate-case": migrateCase,
  };

/** The history row fields the engine determines (docs/data-model.md, case_history). */
export interface HistoryEntry {
  command: HistoryCommand;
  requirementId?: string;
  decisionId?: string;
  evidenceId?: string;
  authority: Authority;
  reason?: string;
  enforcement?: Enforcement;
  requirementStatusesBefore: Record<string, RequirementStatus>;
  requirementStatusesAfter: Record<string, RequirementStatus>;
  milestonesBefore: string[];
  milestonesAfter: string[];
  evidenceIds: string[];
  policyVersionIds: string[];
  /** What the state needs on reload: the changes this command recorded and the rest of `HistoryDetail`. */
  detail: HistoryDetail;
}

export interface Preview {
  ok: true;
  before: Evaluation;
  after: Evaluation;
  difference: Difference;
}

export interface Opened {
  requirementId: string;
  at: Date;
}

export interface Ended {
  state: FinalState;
  reason?: string;
}

/** What the service persists after a command: the new state, the history entry, and the projections. */
export interface Result extends Preview {
  state: CaseState;
  entry: HistoryEntry;
  decision?: Decision;
  evidence?: EvidenceItem;
  supersedesEvidenceId?: string;
  supersededDecisionIds: string[];
  reopenedRequirementIds: string[];
  opened: Opened[];
  changes: Change[];
  ended?: Ended;
  assignments: Assignment[];
  /** The Requirements a `reassign` moved to other Actors. */
  reassigned: string[];
  events: CaseEvent[];
  /** False for a `reevaluate` that changed nothing; the service then writes no history row. */
  changed: boolean;
  notReAdded?: string[];
}

export type Refused = { ok: false; refusal: Refusal };

const statuses = (e: Evaluation): Record<string, RequirementStatus> =>
  Object.fromEntries(e.requirements.map((r) => [r.id, r.status]));

/** How `case_history.command` spells each command: the registry name with underscores. */
const historyCommands: Record<Command | "start-case", HistoryCommand> = {
  "start-case": "start_case",
  decide: "decide",
  reconfirm: "reconfirm",
  "add-evidence": "add_evidence",
  "set-fact": "set_fact",
  reevaluate: "reevaluate",
  "add-requirement": "add_requirement",
  "remove-requirement": "remove_requirement",
  "waive-requirement": "waive_requirement",
  reassign: "reassign",
  "reopen-requirement": "reopen_requirement",
  "close-case": "close_case",
  "migrate-case": "migrate_case",
};

export const historyCommand = (command: Command | "start-case"): HistoryCommand =>
  historyCommands[command];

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

function check(ctx: Context): Refusal | null {
  if (ctx.analysis.ended) return refusals.ended(ctx.analysis.ended.state, ctx.analysis.ended.at);
  return (handlers[ctx.input.command] as Handler).check(ctx);
}

/**
 * Opening: the first time a Requirement is present and applicable it opens now. Only
 * `reopen-requirement` resets an opened Requirement (docs/process-definition.md, Deadlines).
 */
function openRequirements(
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
  reset: string[] = [],
): { state: CaseState; opened: Opened[] } {
  const opened: Opened[] = [];
  const openedAt = { ...state.openedAt };
  for (const id of analysis.order) {
    if (!isActive(analysis.requirements.get(id)) || reset.includes(id)) continue;
    if (openedAt[id] === undefined) {
      openedAt[id] = now;
      opened.push({ requirementId: id, at: now });
    }
  }
  for (const id of reset) opened.push({ requirementId: id, at: now });
  return { state: { ...state, openedAt }, opened };
}

/**
 * The end of a Case, recorded by the command that caused it: an explicit close, a rejection, or a
 * final Milestone reached. Returns the state with the ending recorded and the change, if any.
 */
function recordEnding(
  state: CaseState,
  analysis: CaseAnalysis,
  applied: { changes: Change[]; rejects: boolean },
  actor: Actor,
  sequence: number,
  now: Date,
): { state: CaseState; ended?: Change & { kind: "ended" }; recorded: boolean } {
  const explicit = applied.changes.find((c): c is Change & { kind: "ended" } => c.kind === "ended");
  if (explicit) return { state, ended: explicit, recorded: false };
  if (analysis.ended) return { state, recorded: false };
  const finalReached = [...analysis.normalized.milestones.values()].find(
    (m) => m.final && analysis.milestones.get(m.id)?.reached,
  );
  const end = applied.rejects ? "rejected" : finalReached?.final;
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

/** The evaluation and the desired Assignments of a state, the pair the projections compare. */
const projectionSet = (analysis: CaseAnalysis, state: CaseState, now: Date) => ({
  evaluation: render(analysis, state, now),
  assignments: assignments(analysis, state),
});

type ProjectionSet = ReturnType<typeof projectionSet>;

/** The before-and-after columns of a history row. */
const transition = (before: Evaluation, after: Evaluation) => ({
  requirementStatusesBefore: statuses(before),
  requirementStatusesAfter: statuses(after),
  milestonesBefore: reachedMilestones(before),
  milestonesAfter: reachedMilestones(after),
});

/** Runs the command on a copy and reports what it would change to the actor; nothing is written. */
export function preview(
  state: CaseState,
  input: CommandInput,
  actor: Actor,
  now: Date,
): Preview | Refused {
  const result = run(state, input, actor, now);
  if (!result.ok) return result;
  // Read for the actor, whom the explanations call "you"; what the run persists names everyone.
  const read = (s: CaseState) => render(analyze(s, now), s, now, undefined, actor.id);
  return {
    ok: true,
    before: read(state),
    after: read(result.state),
    difference: result.difference,
  };
}

/** What the run loop reads from any `apply`, whichever command produced it. */
function common(applied: Applied) {
  return {
    changes: applied.changes ?? [],
    supersededDecisionIds: applied.supersededDecisionIds ?? [],
    reopenedRequirementIds:
      applied.command === "decide" || applied.command === "reopen-requirement"
        ? applied.reopenedRequirementIds
        : [],
    rejects: applied.command === "decide" && applied.rejects,
    decision:
      applied.command === "decide" || applied.command === "reconfirm"
        ? applied.decision
        : undefined,
    evidence: applied.command === "add-evidence" ? applied.evidence : undefined,
    supersedesEvidenceId:
      applied.command === "add-evidence" ? applied.supersedesEvidenceId : undefined,
    migration: applied.command === "migrate-case" ? applied.migration : undefined,
    reassignment: applied.command === "reassign" ? applied.reassignment : undefined,
    changedAttributes: applied.command === "reevaluate" ? applied.changedAttributes : undefined,
    changed: applied.command === "reevaluate" ? applied.changed : true,
  };
}

/** Checks, applies, settles opening and ending, and derives everything the service persists. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function run(
  state: CaseState,
  input: CommandInput,
  actor: Actor,
  now: Date,
): Result | Refused {
  const ctx = context(state, input, actor, now);
  const refusal = check(ctx);
  if (refusal) return { ok: false, refusal };
  const applied = (handlers[input.command] as Handler).apply(ctx);
  const a = common(applied);

  const afterApply = analyze(applied.state, now);
  const reset = input.command === "reopen-requirement" ? a.reopenedRequirementIds : [];
  const opening = openRequirements(applied.state, afterApply, now, reset);
  const ending = recordEnding(opening.state, afterApply, a, actor, ctx.sequence, now);
  const next = ending.state;
  const changes = ending.recorded && ending.ended ? [...a.changes, ending.ended] : a.changes;

  const before = projectionSet(ctx.analysis, state, now);
  const after = projectionSet(analyze(next, now), next, now);
  const diff = difference(before.evaluation, after.evaluation);
  const detail: HistoryDetail = {
    changes: changes.map(serializeChange),
    ...(opening.opened.length
      ? {
          opened: opening.opened.map((o) => ({
            requirement_id: o.requirementId,
            at: o.at.toISOString(),
          })),
        }
      : {}),
    ...(a.reassignment ? { reassignment: { actor_ids: a.reassignment.actorIds } } : {}),
    ...(a.changedAttributes ? { changed_attributes: a.changedAttributes } : {}),
    ...(a.migration ? { migration: { ...a.migration, difference: diff } } : {}),
  };
  const entry: HistoryEntry = {
    command: historyCommand(input.command),
    ...(applied.requirementId ? { requirementId: applied.requirementId } : {}),
    ...(a.decision ? { decisionId: a.decision.id } : {}),
    ...(a.evidence ? { evidenceId: a.evidence.id } : {}),
    authority: applied.authority,
    ...(applied.reason ? { reason: applied.reason } : {}),
    ...(applied.enforcement ? { enforcement: applied.enforcement } : {}),
    ...transition(before.evaluation, after.evaluation),
    evidenceIds: a.decision?.evidenceIds ?? (a.evidence ? [a.evidence.id] : []),
    policyVersionIds: a.decision?.policyVersionIds ?? [],
    detail,
  };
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
    supersededDecisionIds: a.supersededDecisionIds,
    reopenedRequirementIds: a.reopenedRequirementIds,
    opened: opening.opened,
    changes,
    ...(ending.ended ? { ended: asEnded(ending.ended) } : {}),
    ...projections(before, after, input.command === "reassign"),
    // Ending a Case is always worth recording, even from a re-evaluation that changed nothing else.
    changed: a.changed || ending.recorded,
    ...(a.migration ? { notReAdded: a.migration.notReAdded } : {}),
  };
}

const projections = (before: ProjectionSet, after: ProjectionSet, reassigning: boolean) => ({
  assignments: after.assignments,
  reassigned: reassigning ? reassignedRequirements(before.assignments, after.assignments) : [],
  events: events(before, after),
});

export interface StartInput {
  definition: ProcessDefinition;
  facts: Record<string, Fact>;
  intake: { formId: string; formResponseId: string; evidenceId: string };
  policies: PolicyVersion[];
  eligibility: Record<string, string[]>;
  names: Names;
}

export interface Started {
  state: CaseState;
  evaluation: Evaluation;
  entry: HistoryEntry;
  opened: Opened[];
  evidence: EvidenceItem;
  ended?: Ended;
  assignments: Assignment[];
  reassigned: string[];
  events: CaseEvent[];
}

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
 * Whether a command records a judgement: `decide` or `reconfirm` on a review or approval
 * Requirement (docs/api-surface.md, Safety tiers). The service refuses these to non-human Actors
 * before the engine runs.
 */
export function targetsJudgement(state: CaseState, input: CommandInput, now: Date): boolean {
  if (input.command !== "decide" && input.command !== "reconfirm") return false;
  const analysis = analyze(state, now);
  const requirementId =
    input.command === "decide"
      ? input.requirementId
      : state.decisions.find((d) => d.id === input.reconfirmsDecisionId)?.requirementId;
  if (!requirementId) return false;
  const kind =
    analysis.requirements.get(requirementId)?.spec.kind ??
    analysis.normalized.requirements.get(requirementId)?.kind;
  return kind !== undefined && isJudgement(kind);
}

/** `start-case`: the initial Requirement set, the intake response as Evidence, and the first evaluation. */
export function startCase(input: StartInput, actor: Actor, now: Date): Started {
  const evidence: EvidenceItem = {
    id: input.intake.evidenceId,
    sequence: 1,
    at: now,
    kind: "form_response",
    formId: input.intake.formId,
    formResponseId: input.intake.formResponseId,
  };
  const empty: CaseState = {
    definition: input.definition,
    facts: input.facts,
    factChanges: [],
    evidence: [evidence],
    decisions: [],
    changes: [],
    reassignments: [],
    openedAt: {},
    policies: input.policies,
    eligibility: input.eligibility,
    names: input.names,
    lastSequence: 1,
  };
  const analysis = analyze(empty, now);
  const opening = openRequirements(empty, analysis, now);
  // A Case whose final Milestone needs nothing at all ends as it starts; the end is recorded here.
  const ending = recordEnding(
    opening.state,
    analysis,
    { changes: [], rejects: false },
    actor,
    1,
    now,
  );
  const state = ending.state;
  const after = projectionSet(analyze(state, now), state, now);
  const before = { evaluation: emptyEvaluation, assignments: [] };
  return {
    state,
    evaluation: after.evaluation,
    entry: {
      command: historyCommand("start-case"),
      evidenceId: evidence.id,
      authority: "project.write",
      ...transition(emptyEvaluation, after.evaluation),
      evidenceIds: [evidence.id],
      policyVersionIds: [],
      detail: {
        changes: ending.ended ? [serializeChange(ending.ended)] : [],
        opened: opening.opened.map((o) => ({
          requirement_id: o.requirementId,
          at: o.at.toISOString(),
        })),
      },
    },
    opened: opening.opened,
    evidence,
    ...(ending.ended ? { ended: asEnded(ending.ended) } : {}),
    ...projections(before, after, false),
    events: events(before, after).filter(
      (e) =>
        e.type !== "case.requirement_changed" &&
        !(e.type === "case.stage_changed" && e.payload.status === "not_entered"),
    ),
  };
}

export type { CommandInput };
