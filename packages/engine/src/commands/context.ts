import type {
  Authority,
  Enforcement,
  ProcessDefinition,
  Refusal,
  Requirement,
  ReturnAskAbout,
} from "@ofrecord/schemas";
import type { WorkingCalendar } from "../calendar.ts";
import type { DecidingCheck } from "../check-sentences.ts";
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
      /** On a Return, what each of its asks is about (A), which the Decision keeps. */
      asks?: ReturnAskAbout[];
    }
  | { command: "reconfirm"; decisionId: string; reconfirmsDecisionId: string; onBehalfOf?: string }
  | ({ command: "add-evidence"; evidenceId: string } & Omit<EvidenceItem, "id" | "sequence" | "at">)
  | { command: "set-fact"; attribute: string; value: Fact }
  /**
   * `calendar`, when given, is the working calendar the Case's deadlines count in from now on (null
   * for UTC, every day), which an Organization's recompute moves it onto.
   */
  | {
      command: "reevaluate";
      facts: Record<string, Fact>;
      changedAttributes: string[];
      calendar?: WorkingCalendar | null;
      /**
       * An App uninstalled (ADR 0014, section 1): its App Actor and name. The state's eligibility
       * already asks no one for it; the entry records why its open Assignments were cancelled.
       */
      uninstalled?: { actorId: string; name: string };
    }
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
  | { command: "reassign"; requirementId: string; claim: "take" | "release" | "aside" }
  | { command: "reopen-requirement"; requirementId: string; reason: string }
  /**
   * A person's reminder to the people a Requirement waits on (wave 7, CL-3), as Ramp's Remind: who
   * started the case (the state's `submitterId`), or someone who manages assignments, once a day
   * each for each Requirement, apart from the scheduled reminders and their cap (DECISIONS.md).
   * `asking` is whom its open Assignments ask, as the service reads them under the Case lock: the
   * people they name, and the Roles of their pools, which the entry records as Roles, never as
   * their members.
   */
  | {
      command: "remind";
      requirementId: string;
      asking: { actorIds: string[]; roles: string[] };
      /** It waits on the person reminding alone, whom a reminder never tells. */
      onlyYou: boolean;
      /** The Actors it waits on that read no notice, when no one could be told in their place. */
      unreached: string[];
      /** When this person last reminded about this Requirement, from the Case's history. */
      lastRemindedAt: Date | null;
    }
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
  /** Whom a `remind` reminded: the people named, and the pools by their Roles. */
  reminded?: { actorIds: string[]; roles: string[] };
  migration?: Migration;
  /** Sentences the difference ends with: what a migration does to the Checks. */
  notes?: string[];
  /** On a Check's Decision, the Checks it rested on (A). */
  checks?: DecidingCheck[];
  /**
   * An Organization owner's waiver, removal, or override past separation of duties: the
   * Requirement they decided, or null for having submitted the case.
   */
  separationBypassed?: { requirementId: string | null };
  /** A recount onto another working calendar: the one the Case counted in before, and after. */
  calendar?: { from: WorkingCalendar | null; to: WorkingCalendar | null };
  /** An App whose uninstalling cancelled what waited on it here. */
  uninstalled?: { actorId: string; name: string };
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

/** That the Case has ended, which refuses every command but `reopen-case` before its own check. */
export const endedRefusal = (
  state: Pick<CaseState, "calendar">,
  analysis: Pick<CaseAnalysis, "ended">,
): Refusal | null =>
  analysis.ended
    ? refusals.ended(analysis.ended.state, analysis.ended.at, state.calendar?.timeZone)
    : null;

/** The Requirement on the Case, or the refusal that explains why it is not there. */
export function requirementOf(
  ctx: Pick<Context, "analysis"> & Partial<Pick<Context, "state">>,
  id: string,
): RequirementAnalysis | Refusal {
  const a = ctx.analysis.requirements.get(id);
  if (!a) return refusals.unknownRequirement();
  if (!a.present) {
    return a.removedBy
      ? refusals.removedRequirement(a.spec.name, a.removedBy.at, ctx.state?.calendar?.timeZone)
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
