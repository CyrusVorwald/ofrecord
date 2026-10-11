import type {
  Authority,
  Enforcement,
  ProcessDefinition,
  Refusal,
  Requirement,
} from "@ofrecord/schemas";
import type { DecidingCheck } from "../check-sentences.ts";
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
      /** The current Evidence the caller was shown, when it names it; refused if that changed since. */
      shownEvidenceIds?: string[];
      /** From the Check Actor: the Checks the Decision rests on, which its sentence names (A). */
      checks?: DecidingCheck[];
      /** The delegator the Actor decides for, who becomes the decider (2). */
      onBehalfOf?: string;
      /** For an Outcome that satisfies with a condition, the Condition's text (2). */
      conditionText?: string;
    }
  | { command: "reconfirm"; decisionId: string; reconfirmsDecisionId: string; onBehalfOf?: string }
  | ({ command: "add-evidence"; evidenceId: string } & Omit<EvidenceItem, "id" | "sequence" | "at">)
  | { command: "set-fact"; attribute: string; value: Fact }
  | { command: "reevaluate"; facts: Record<string, Fact>; changedAttributes: string[] }
  | { command: "add-requirement"; requirementId?: string; requirement?: undefined; reason: string }
  | {
      command: "add-requirement";
      requirementId?: string;
      requirement: Requirement;
      reason: string;
      references: References;
    }
  | { command: "remove-requirement"; requirementId: string; reason: string }
  | { command: "waive-requirement"; requirementId: string; reason: string }
  | { command: "override-veto"; requirementId: string; reason: string }
  | { command: "reassign"; requirementId: string; actorIds: string[] | null }
  /** `claim-assignment` (2): the Actor takes the pool, or gives back their own claim. */
  | { command: "reassign"; requirementId: string; claim: "take" | "release" }
  | { command: "reopen-requirement"; requirementId: string; reason: string }
  | { command: "close-case"; reason: string }
  /** `changedAttributes`: the Attributes whose values changed while the Case was ended. */
  | { command: "reopen-case"; reason: string; changedAttributes: string[] }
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

export interface Migration {
  added: string[];
  removed: string[];
  migrated: string[];
  notReAdded: string[];
}

/**
 * What every `apply` hands back for the service to persist, besides the new state; a field the
 * command cannot produce is absent.
 */
export interface Applied {
  state: CaseState;
  authority: Authority;
  requirementId?: string;
  reason?: string;
  enforcement?: Enforcement;
  /** Changes this command recorded; empty when absent. */
  changes?: Change[];
  /** Decisions a reset or removal superseded; empty when absent. */
  supersededDecisionIds?: string[];
  /** False when the command changed nothing, so nothing is recorded; true when absent. */
  changed?: boolean;
  decision?: Decision;
  /** A decision whose Outcome rejects, which ends the Case. */
  rejects?: boolean;
  evidence?: EvidenceItem;
  supersedesEvidenceId?: string;
  changedAttributes?: string[];
  reassignment?: { actorIds: string[] | null };
  migration?: Migration;
  /** Sentences the difference ends with: what a migration does to the Checks. */
  notes?: string[];
  /** On a Check's Decision, the Checks it rested on (A). */
  checks?: DecidingCheck[];
}

export interface Handler<I extends CommandInput = CommandInput> {
  check(ctx: Context<I>): Refusal | null;
  apply(ctx: Context<I>): Applied;
}

/** Who recorded a change, in which entry, and when: the stamp every change a command records carries. */
export const stamp = (ctx: Context): { by: string; sequence: number; at: Date } => ({
  by: ctx.actor.id,
  sequence: ctx.sequence,
  at: ctx.now,
});

/**
 * The permission each command rests on before anything about it is read, with the verb its refusal
 * completes "does not have permission to" with. A decision rests on who is asked, a reassignment
 * on managing assignments or being asked, a claim on being in the pool, and adding a Requirement
 * on `route` or the Requirement's `plannableBy`, so their handlers check those, a non-person first.
 */
const commandPermissions: Partial<
  Record<Command | "claim-assignment", readonly [Permission, string]>
> = {
  "add-evidence": [permissions.write, "add evidence"],
  "set-fact": [permissions.write, "change this case"],
  "remove-requirement": [permissions.route, "remove a requirement"],
  "waive-requirement": [permissions.waive, "waive a requirement"],
  "override-veto": [permissions.override, "override a veto"],
  "reopen-requirement": [permissions.route, "reopen a requirement"],
  "close-case": [permissions.route, "close this case"],
  "reopen-case": [permissions.route, "reopen this case"],
  "migrate-case": [permissions.route, "migrate this case"],
};

/**
 * The refusal when the Actor lacks the permission a command rests on, or null: `run` checks it
 * before the command's own check, and the service before it reads anything a command's body
 * names, so a caller without it learns nothing more (docs/case-model.md, Execution core).
 */
export function commandAuthority(
  ctx: Pick<Context, "actor" | "state">,
  command: Command | "claim-assignment",
): Refusal | null {
  // An External Participant adds evidence by being asked, which `add-evidence`'s own check holds (2).
  if (command === "add-evidence" && ctx.actor.kind === "external_participant") return null;
  const [permission, verb] = commandPermissions[command] ?? [];
  if (!permission || ctx.actor.permissions.includes(permission)) return null;
  return refusals.permission(actorName(ctx.state.names.actors, ctx.actor.id), verb as string);
}

/** The Requirement on the Case, or the refusal that explains why it is not there. */
export function requirementOf(
  ctx: Pick<Context, "analysis">,
  id: string,
): RequirementAnalysis | Refusal {
  const a = ctx.analysis.requirements.get(id);
  if (!a) return refusals.unknownRequirement();
  if (!a.present) {
    return a.removedBy
      ? refusals.removedRequirement(a.spec.name, a.removedBy.at)
      : refusals.unknownRequirement();
  }
  return a;
}

export const isRefusal = (x: RequirementAnalysis | Refusal): x is Refusal => "code" in x;

/** Counted Decision ids on a Requirement (with their reconfirmations), which a reset supersedes. */
export function countedDecisionIds(a: RequirementAnalysis, state: CaseState): string[] {
  const ids = a.decisions.counted.map((d) => d.id);
  const reconfirmations = state.decisions
    .filter((d) => ids.includes(d.reconfirmsDecisionId ?? ""))
    .map((d) => d.id);
  return [...ids, ...reconfirmations];
}

/** The state with each Attribute recorded as changed by this command, as the impact policy reads it. */
export const withFactChanges = (ctx: Context, state: CaseState, attributes: string[]) => ({
  ...state,
  factChanges: [
    ...state.factChanges,
    ...attributes.map((attribute) => ({ attribute, sequence: ctx.sequence, at: ctx.now })),
  ],
  lastSequence: ctx.sequence,
});

export const withChanges = (state: CaseState, changes: Change[]): CaseState => ({
  ...state,
  changes: [...state.changes, ...changes],
  lastSequence: Math.max(state.lastSequence, ...changes.map((c) => c.sequence)),
});
