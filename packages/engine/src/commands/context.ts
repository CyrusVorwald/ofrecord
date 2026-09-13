import type { ProcessDefinition, Refusal, Requirement } from "@ofrecord/schemas";
import { normalize } from "../definition.ts";
import {
  analyzeCase,
  type CaseAnalysis,
  type RequirementAnalysis,
} from "../evaluate/requirements.ts";
import { refusals } from "../refusals.ts";
import type {
  Actor,
  CaseState,
  Change,
  Decision,
  EvidenceItem,
  Fact,
  References,
} from "../state.ts";

/** Engine-level command inputs; the service maps wire bodies (packages/schemas commands) onto these. */
export type CommandInput =
  | {
      command: "decide";
      requirementId: string;
      decisionId: string;
      outcome: string;
      rationale?: string;
      evidenceIds?: string[];
      onBehalfOfActorId?: string;
    }
  | { command: "reconfirm"; decisionId: string; reconfirmsDecisionId: string }
  | ({ command: "add-evidence"; evidenceId: string } & Omit<EvidenceItem, "id" | "sequence" | "at">)
  | { command: "set-fact"; attribute: string; value: Fact }
  | { command: "reevaluate"; facts: Record<string, Fact>; changedAttributes: string[] }
  | {
      command: "add-requirement";
      requirementId?: string;
      requirement?: Requirement;
      reason: string;
      references?: References;
    }
  | { command: "remove-requirement"; requirementId: string; reason: string }
  | { command: "waive-requirement"; requirementId: string; reason: string }
  | { command: "reassign"; requirementId: string; actorIds: string[] | null }
  | { command: "reopen-requirement"; requirementId: string; reason: string }
  | { command: "close-case"; reason: string }
  | { command: "migrate-case"; definition: ProcessDefinition };

export type Command = CommandInput["command"];

export interface Context<I extends CommandInput = CommandInput> {
  state: CaseState;
  analysis: CaseAnalysis;
  actor: Actor;
  input: I;
  now: Date;
  sequence: number;
}

/** What `apply` hands back for the service to persist, besides the new state. */
export interface Applied {
  state: CaseState;
  authority: string;
  requirementId?: string;
  decision?: Decision;
  evidence?: EvidenceItem;
  supersedesEvidenceId?: string;
  changes: Change[];
  supersededDecisionIds: string[];
  reopenedRequirementIds: string[];
  reason?: string;
  enforcement?: string;
  /** For `rejects` Outcomes; the run loop records the end. */
  rejects?: boolean;
  /** For `reevaluate`: nothing to record when false. */
  changed?: boolean;
  /** For `migrate-case`. */
  migration?: { added: string[]; removed: string[]; migrated: string[]; notReAdded: string[] };
  /** For `reassign` and `reevaluate`, so the history row can carry what the state needs on reload. */
  reassignment?: { actorIds: string[] | null };
  changedAttributes?: string[];
}

export interface Handler<I extends CommandInput = CommandInput> {
  check(ctx: Context<I>): Refusal | null;
  apply(ctx: Context<I>): Applied;
}

export const actorName = (state: CaseState, id: string): string =>
  state.names.actors[id] ?? "Someone";

/** The Requirement on the Case, or the refusal that explains why it is not there. */
export function requirementOf(ctx: Context, id: string): RequirementAnalysis | Refusal {
  const a = ctx.analysis.requirements.get(id);
  if (!a) return refusals.unknownRequirement();
  if (!a.present) {
    return a.removedBy
      ? refusals.removedRequirement(a.spec.name, a.removedBy.at)
      : refusals.unknownRequirement();
  }
  return a;
}

export const isRefusal = (x: unknown): x is Refusal =>
  typeof x === "object" && x !== null && "code" in x && "message" in x && !("spec" in x);

export function reanalyze(state: CaseState, now: Date): CaseAnalysis {
  return analyzeCase(state, now, normalize(state.definition));
}

/** Counted Decision ids on a Requirement (with their reconfirmations), which a reset supersedes. */
export function countedDecisionIds(a: RequirementAnalysis, state: CaseState): string[] {
  const ids = a.decisions.counted.map((d) => d.id);
  const reconfirmations = state.decisions
    .filter(
      (d) =>
        d.kind === "reconfirm" &&
        d.reconfirmsDecisionId !== undefined &&
        ids.includes(d.reconfirmsDecisionId),
    )
    .map((d) => d.id);
  return [...ids, ...reconfirmations];
}

export const withChanges = (state: CaseState, changes: Change[]): CaseState => ({
  ...state,
  changes: [...state.changes, ...changes],
  lastSequence: Math.max(state.lastSequence, ...changes.map((c) => c.sequence)),
});

/** What a Requirement waits for, as names, for refusals. */
export function waitsFor(ctx: Context, a: RequirementAnalysis): string[] {
  return [
    ...a.blockedByRequirements.map((id) => ctx.analysis.requirements.get(id)?.spec.name ?? id),
    ...a.blockedByMilestones.map(
      (id) => `the ${ctx.analysis.normalized.milestones.get(id)?.name ?? id} milestone`,
    ),
    ...a.pendingReturns.map(
      (r) =>
        `${ctx.analysis.requirements.get(r.requirementId)?.spec.name ?? r.requirementId} to be resubmitted`,
    ),
  ];
}
