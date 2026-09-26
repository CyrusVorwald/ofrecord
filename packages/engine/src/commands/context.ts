import type {
  Authority,
  Enforcement,
  ProcessDefinition,
  Refusal,
  Requirement,
} from "@ofrecord/schemas";
import { type Permission, permissions } from "../evaluate/actions.ts";
import { actorName } from "../evaluate/names.ts";
import type { CaseAnalysis, RequirementAnalysis } from "../evaluate/requirements.ts";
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
export type Input<C extends Command> = Extract<CommandInput, { command: C }>;

export interface Context<I extends CommandInput = CommandInput> {
  state: CaseState;
  analysis: CaseAnalysis;
  actor: Actor;
  input: I;
  now: Date;
  sequence: number;
}

/** What every `apply` hands back for the service to persist, besides the new state. */
interface AppliedBase {
  state: CaseState;
  authority: Authority;
  requirementId?: string;
  reason?: string;
  enforcement?: Enforcement;
  /** Changes this command recorded; empty when absent. */
  changes?: Change[];
  /** Decisions a reset or removal superseded; empty when absent. */
  supersededDecisionIds?: string[];
}

export interface Migration {
  added: string[];
  removed: string[];
  migrated: string[];
  notReAdded: string[];
}

/** What `apply` hands back, by command, so the run loop reads only what the command can produce. */
export type Applied =
  | (AppliedBase & {
      command: "decide";
      decision: Decision;
      rejects: boolean;
      reopenedRequirementIds: string[];
    })
  | (AppliedBase & { command: "reconfirm"; decision: Decision })
  | (AppliedBase & {
      command: "add-evidence";
      evidence: EvidenceItem;
      supersedesEvidenceId?: string;
    })
  | (AppliedBase & { command: "set-fact" })
  | (AppliedBase & { command: "reevaluate"; changed: boolean; changedAttributes: string[] })
  | (AppliedBase & { command: "add-requirement" })
  | (AppliedBase & { command: "remove-requirement" })
  | (AppliedBase & { command: "waive-requirement" })
  | (AppliedBase & { command: "reassign"; reassignment: { actorIds: string[] | null } })
  | (AppliedBase & { command: "reopen-requirement"; reopenedRequirementIds: string[] })
  | (AppliedBase & { command: "close-case" })
  | (AppliedBase & { command: "migrate-case"; migration: Migration });

export type AppliedFor<C extends Command> = Extract<Applied, { command: C }>;

export interface Handler<I extends CommandInput = CommandInput> {
  check(ctx: Context<I>): Refusal | null;
  apply(ctx: Context<I>): AppliedFor<I["command"]>;
}

/** Who recorded a change, in which entry, and when: the stamp every change a command records carries. */
export const stamp = (ctx: Context): { by: string; sequence: number; at: Date } => ({
  by: ctx.actor.id,
  sequence: ctx.sequence,
  at: ctx.now,
});

/** The refusal when the Actor lacks `permission`, or null; `verb` completes "does not have permission to". */
export const requirePermission = (
  ctx: Context,
  permission: Permission,
  verb: string,
): Refusal | null =>
  ctx.actor.permissions.includes(permission)
    ? null
    : refusals.permission(actorName(ctx.state.names.actors, ctx.actor.id), verb);

/** The refusal when the Actor lacks `project.route`, or null. */
export const route = (ctx: Context, verb: string): Refusal | null =>
  requirePermission(ctx, permissions.route, verb);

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
