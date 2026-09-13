import type {
  Difference,
  Evaluation,
  HistoryDetail,
  ProcessDefinition,
  Refusal,
  RequirementStatus,
} from "@ofrecord/schemas";
import { normalize } from "../definition.ts";
import { difference } from "../difference.ts";
import { analyzeCase, type CaseAnalysis, render } from "../evaluate/index.ts";
import {
  type Assignment,
  type AssignmentChanges,
  assignmentChanges,
  assignments,
  type CaseEvent,
  events,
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
import type { Applied, CommandInput, Context, Handler } from "./context.ts";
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
  command: string;
  requirementId?: string;
  decisionId?: string;
  evidenceId?: string;
  authority: string;
  reason?: string;
  enforcement?: string;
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

export interface Result extends Preview {
  state: CaseState;
  entry: HistoryEntry;
  decision?: Decision;
  evidence?: EvidenceItem;
  supersedesEvidenceId?: string;
  supersededDecisionIds: string[];
  reopenedRequirementIds: string[];
  opened: { requirementId: string; at: Date }[];
  changes: Change[];
  ended?: { state: "approved" | "closed" | "rejected"; reason?: string };
  assignments: Assignment[];
  assignmentChanges: AssignmentChanges;
  events: CaseEvent[];
  /** False for a `reevaluate` that changed nothing; the service then writes no history row. */
  changed: boolean;
  notReAdded?: string[];
}

export type Refused = { ok: false; refusal: Refusal };

const statuses = (e: Evaluation): Record<string, RequirementStatus> =>
  Object.fromEntries(e.requirements.map((r) => [r.id, r.status]));
const reached = (e: Evaluation): string[] => e.milestones.filter((m) => m.reached).map((m) => m.id);
const present = (a: CaseAnalysis, id: string): boolean => {
  const r = a.requirements.get(id);
  return r?.present === true && r.applies;
};

/** A JSON-safe copy of a change for the history row's detail column. */
function serializeChange(c: Change): HistoryDetail["changes"][number] {
  const { at, ...rest } = c;
  return { ...rest, at: at.toISOString() } as HistoryDetail["changes"][number];
}

function context<I extends CommandInput>(
  state: CaseState,
  input: I,
  actor: Actor,
  now: Date,
): Context<I> {
  const analysis = analyzeCase(state, now, normalize(state.definition));
  return { state, analysis, actor, input, now, sequence: state.lastSequence + 1 };
}

function check(ctx: Context): Refusal | null {
  if (ctx.analysis.ended) return refusals.ended(ctx.analysis.ended.state, ctx.analysis.ended.at);
  return (handlers[ctx.input.command] as Handler).check(ctx);
}

/** The end of a Case, recorded by the command that caused it: closed, then rejected, then a final Milestone. */
function ending(
  analysis: CaseAnalysis,
  applied: Pick<Applied, "changes" | "rejects">,
  actor: Actor,
  sequence: number,
  now: Date,
): (Change & { kind: "ended" }) | undefined {
  const explicit = applied.changes.find((c): c is Change & { kind: "ended" } => c.kind === "ended");
  if (explicit || analysis.ended) return explicit;
  const finalReached = [...analysis.normalized.milestones.values()].find(
    (m) => m.final && analysis.milestones.get(m.id)?.reached,
  );
  const state = applied.rejects ? "rejected" : finalReached?.final;
  return state ? { kind: "ended", state, by: actor.id, sequence, at: now } : undefined;
}

/** Runs the command on a copy and reports what it would change; nothing is written. */
export function preview(
  state: CaseState,
  input: CommandInput,
  actor: Actor,
  now: Date,
): Preview | Refused {
  const result = run(state, input, actor, now);
  if (!result.ok) return result;
  return { ok: true, before: result.before, after: result.after, difference: result.difference };
}

/** Checks, applies, records the end of the Case if the command ended it, and derives everything the service persists. */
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
  let next = applied.state;
  const afterApply = analyzeCase(next, now, normalize(next.definition));

  // Opening: the first time a Requirement is present and applicable. Only `reopen-requirement`
  // resets an opened Requirement (docs/process-definition.md, Deadlines).
  const opened: { requirementId: string; at: Date }[] = [];
  const openedAt = { ...next.openedAt };
  const reset = input.command === "reopen-requirement" ? applied.reopenedRequirementIds : [];
  for (const id of afterApply.order) {
    if (!present(afterApply, id) || reset.includes(id)) continue;
    if (openedAt[id] === undefined) {
      openedAt[id] = now;
      opened.push({ requirementId: id, at: now });
    }
  }
  for (const id of reset) opened.push({ requirementId: id, at: now });
  next = { ...next, openedAt };

  const endedChange = ending(afterApply, applied, actor, ctx.sequence, now);
  const explicitEnd = applied.changes.some((c) => c.kind === "ended");
  if (endedChange && !explicitEnd) {
    next = { ...next, changes: [...next.changes, endedChange] };
    applied.changes.push(endedChange);
  }
  const ended: Result["ended"] | undefined = endedChange
    ? { state: endedChange.state, ...(endedChange.reason ? { reason: endedChange.reason } : {}) }
    : undefined;

  const afterAnalysis = analyzeCase(next, now, normalize(next.definition));
  const before = render(ctx.analysis, state, now);
  const after = render(afterAnalysis, next, now);
  const beforeSet = { evaluation: before, assignments: assignments(ctx.analysis, state) };
  const afterSet = { evaluation: after, assignments: assignments(afterAnalysis, next) };
  const diff = difference(before, after);
  const detail: HistoryDetail = {
    changes: applied.changes.map(serializeChange),
    ...(opened.length
      ? { opened: opened.map((o) => ({ requirement_id: o.requirementId, at: o.at.toISOString() })) }
      : {}),
    ...(applied.reassignment ? { reassignment: { actor_ids: applied.reassignment.actorIds } } : {}),
    ...(applied.changedAttributes ? { changed_attributes: applied.changedAttributes } : {}),
    ...(applied.migration ? { migration: { ...applied.migration, difference: diff } } : {}),
  };
  const entry: HistoryEntry = {
    command: input.command.replace(/-/g, "_"),
    ...(applied.requirementId ? { requirementId: applied.requirementId } : {}),
    ...(applied.decision ? { decisionId: applied.decision.id } : {}),
    ...(applied.evidence ? { evidenceId: applied.evidence.id } : {}),
    authority: applied.authority,
    ...(applied.reason ? { reason: applied.reason } : {}),
    ...(applied.enforcement ? { enforcement: applied.enforcement } : {}),
    requirementStatusesBefore: statuses(before),
    requirementStatusesAfter: statuses(after),
    milestonesBefore: reached(before),
    milestonesAfter: reached(after),
    evidenceIds: applied.decision?.evidenceIds ?? (applied.evidence ? [applied.evidence.id] : []),
    policyVersionIds: applied.decision?.policyVersionIds ?? [],
    detail,
  };
  return {
    ok: true,
    state: next,
    before,
    after,
    difference: diff,
    entry,
    ...(applied.decision ? { decision: applied.decision } : {}),
    ...(applied.evidence ? { evidence: applied.evidence } : {}),
    ...(applied.supersedesEvidenceId ? { supersedesEvidenceId: applied.supersedesEvidenceId } : {}),
    supersededDecisionIds: applied.supersededDecisionIds,
    reopenedRequirementIds: applied.reopenedRequirementIds,
    opened,
    changes: applied.changes,
    ...(ended ? { ended } : {}),
    assignments: afterSet.assignments,
    assignmentChanges: assignmentChanges(beforeSet, afterSet, input.command),
    events: events(beforeSet, afterSet, input.command),
    // Ending a Case is always worth recording, even from a re-evaluation that changed nothing else.
    changed: (applied.changed ?? true) || (endedChange !== undefined && !explicitEnd),
    ...(applied.migration ? { notReAdded: applied.migration.notReAdded } : {}),
  };
}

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
  opened: { requirementId: string; at: Date }[];
  evidence: EvidenceItem;
  ended?: { state: "approved" | "closed" | "rejected" };
  assignments: Assignment[];
  assignmentChanges: AssignmentChanges;
  events: CaseEvent[];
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
  const analysis = analyzeCase(empty, now, normalize(empty.definition));
  const opened: Started["opened"] = [];
  const openedAt: Record<string, Date> = {};
  for (const id of analysis.order) {
    if (present(analysis, id)) {
      openedAt[id] = now;
      opened.push({ requirementId: id, at: now });
    }
  }
  let state: CaseState = { ...empty, openedAt };
  // A Case whose final Milestone needs nothing at all ends as it starts; the end is recorded here.
  const endedChange = ending(analysis, { changes: [] }, actor, 1, now);
  if (endedChange) state = { ...state, changes: [endedChange] };
  const finalAnalysis = analyzeCase(state, now, normalize(state.definition));
  const evaluation = render(finalAnalysis, state, now);
  const nothing: Evaluation = {
    requirements: [],
    stages: [],
    milestones: [],
    blockers: [],
    actions: [],
  };
  const projected = assignments(finalAnalysis, state);
  const beforeSet = { evaluation: nothing, assignments: [] };
  const afterSet = { evaluation, assignments: projected };
  return {
    state,
    evaluation,
    entry: {
      command: "start_case",
      evidenceId: evidence.id,
      authority: "project.write",
      requirementStatusesBefore: {},
      requirementStatusesAfter: statuses(evaluation),
      milestonesBefore: [],
      milestonesAfter: reached(evaluation),
      evidenceIds: [evidence.id],
      policyVersionIds: [],
      detail: {
        changes: endedChange ? [serializeChange(endedChange)] : [],
        opened: opened.map((o) => ({ requirement_id: o.requirementId, at: o.at.toISOString() })),
      },
    },
    opened,
    evidence,
    ...(endedChange ? { ended: { state: endedChange.state } } : {}),
    assignments: projected,
    assignmentChanges: assignmentChanges(beforeSet, afterSet, "start-case"),
    events: events(beforeSet, afterSet, "start-case").filter(
      (e) =>
        e.type !== "case.requirement_changed" &&
        !(e.type === "case.stage_changed" && e.payload.status === "not_entered"),
    ),
  };
}

export type { CommandInput };
