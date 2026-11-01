import { z } from "zod";
import { authorityEnum } from "./actors.ts";
import { since } from "./api-versions.ts";
import { finalStates, requirementKinds } from "./lists.ts";
import {
  ConditionSpec,
  enforcements,
  milestoneFinals,
  outcomeEffects,
} from "./process-definition.ts";

export const requirementStatuses = [
  "not_applicable",
  "blocked",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "needs_reconfirmation",
  "withdrawn",
  "ended",
] as const;
export type RequirementStatus = (typeof requirementStatuses)[number];

export const requirementOrigins = ["definition", "added", "condition"] as const;
const stageStatuses = ["not_entered", "active", "complete", "ended"] as const;

export const DecisionRef = z
  .object({
    id: z.string(),
    actorId: z.string(),
    deciderId: z.string(),
    outcome: z.string(),
    at: z.string(),
  })
  .meta({ id: "DecisionRef" });
export type DecisionRef = z.infer<typeof DecisionRef>;

const Remaining = z
  .object({
    needed: z.int(),
    decided: z.int(),
    pending: z.int(),
    sentence: z.string(),
  })
  .meta({ id: "Remaining" });

export const EvidenceStatus = z
  .object({
    needs: z.array(z.string()),
    missing: z.array(z.string()),
    stale: z.array(z.string()),
    superseded: z.array(z.string()),
    /**
     * The document types it asks for, those still missing first, each once, with the Document a
     * file of the type becomes a new Version of and the sentence that says so.
     */
    accepts: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        missing: z.boolean(),
        /** A Return still in force asks for a new file of it, which is not here yet (wave 7). */
        returned: since(z.boolean(), "2026-10-21"),
        replaces: z.object({ id: z.string(), name: z.string(), sentence: z.string() }).nullable(),
      }),
    ),
  })
  .meta({ id: "EvidenceStatus" });

const checklistKinds = [
  "dependencies",
  "evidence",
  "checks",
  "separation",
  "deadline",
  "others",
] as const;

/**
 * One condition of a decision, as GitHub's merge box lists them above Merge: what it is about,
 * whether it holds now, and the engine's sentence. A deadline that passed is not met; it does not
 * stop the decision.
 */
export const ChecklistLine = z
  .object({
    kind: z.enum(checklistKinds),
    met: z.boolean(),
    sentence: z.string(),
    /** On the Checks' line, true when all it waits for is a Check still running. */
    running: z.boolean().optional(),
    /**
     * On the Checks' line, how many Checks stand in the way, each one thing to look at, as the
     * line above counts them (clarity critique: "1 thing" above three concerns).
     */
    things: since(z.int().optional(), "2026-10-21"),
  })
  .meta({ id: "ChecklistLine" });
export type ChecklistLine = z.infer<typeof ChecklistLine>;

export const RequirementEvaluation = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(requirementKinds),
    enforcement: z.enum(enforcements),
    origin: z.enum(requirementOrigins),
    status: z.enum(requirementStatuses),
    /** The Stage that holds it, whatever its status; null when the definition has no Stages. */
    stageId: z.string().nullable(),
    whyRequired: z.string(),
    /** Why the reader may act on it, when they are asked or may decide: "You hold the Approver role in Purchasing." */
    whyYouMayAct: z.string().nullable(),
    blockedBy: z.array(z.string()),
    satisfiedBy: z.array(DecisionRef),
    needsReconfirmation: z.array(z.object({ decision: DecisionRef, trigger: z.string() })),
    waivedBy: z.object({ actorId: z.string(), reason: z.string(), at: z.string() }).optional(),
    /** The veto in force (2). */
    vetoedBy: DecisionRef.optional(),
    /** Who took it from its pool, while it is still to be worked (2). */
    claimedBy: z.string().optional(),
    /**
     * While it asks a Party with no one invited (2): the Party's Record and the sentence its
     * explanation says it in, which the case page links to the Party's people.
     */
    noOneInvited: z.object({ partyRecordId: z.string(), sentence: z.string() }).optional(),
    changedBy: z
      .object({
        kind: z.enum(["added", "removed"]),
        actorId: z.string(),
        reason: z.string().optional(),
        at: z.string(),
      })
      .optional(),
    remaining: Remaining,
    dueAt: z.string().optional(),
    /** The day a deadline from a fact or in business days names, `YYYY-MM-DD`; it falls due at the midnight that ends it in the Organization's zone, `dueAt`. */
    dueOn: z.string().optional(),
    /** The deadline of a Requirement still to be worked, as its own sentence: "It is due on 30 September 2026." */
    dueSentence: z.string().nullable(),
    overdue: z.boolean(),
    /**
     * Since when its deadline is paused, while a Return it made waits for what it returned to come
     * back (owner decision 2026-10-21); absent otherwise. Paused, it is neither overdue nor escalated.
     */
    pausedSince: since(z.string().optional(), "2026-10-21"),
    /**
     * A task an operation completes, never a decision (wave 7): the External Participant whose
     * access code it asks to be set, which the case page opens it on; absent otherwise.
     */
    completedBy: since(z.object({ setAccessCode: z.string() }).optional(), "2026-10-21"),
    waitingOn: z.array(z.string()),
    eligible: z.array(z.string()),
    barred: z.array(z.object({ actorId: z.string(), reason: z.string() })),
    /**
     * The rule it is decided by and who may still decide it, where the decision is made: "Any one of
     * you or Avery Admin can decide." Absent once it needs no decision or no one may decide it.
     */
    whoDecides: since(z.string().optional(), "2026-10-21"),
    evidence: EvidenceStatus,
    outcomes: z.array(
      z.object({
        name: z.string(),
        effect: z.enum(outcomeEffects),
        rationaleRequired: z.boolean(),
        /** For an Outcome that satisfies with a condition (2): the author's hint, which describes its field. */
        conditionHint: z.string().optional(),
      }),
    ),
    /** The reason field's help: "Needed for Return and Reject." or "Optional." */
    reasonHelp: z.string(),
    /** Why it stands as it does, without its deadline, which `dueSentence` says. */
    explanation: z.string(),
    /**
     * What must be true before a decision completes it, while it is still to be worked: what it
     * waits for, its evidence, its Checks, separation of duties, its deadline, and who else must
     * decide, each line only where the requirement has that condition; empty otherwise.
     */
    checklist: z.array(ChecklistLine),
    /**
     * The engine's line above `checklist`, as GitHub's merge box heads its list: "Ready to decide."
     * or "2 things to look at before you decide."; absent with no lines.
     */
    checklistSummary: z.string().optional(),
  })
  .meta({ id: "RequirementEvaluation" });
export type RequirementEvaluation = z.infer<typeof RequirementEvaluation>;

export const StageEvaluation = z
  .object({
    id: z.string(),
    name: z.string(),
    status: z.enum(stageStatuses),
    open: z.array(z.string()),
    explanation: z.string(),
  })
  .meta({ id: "StageEvaluation" });
export type StageEvaluation = z.infer<typeof StageEvaluation>;

export const MilestoneEvaluation = z
  .object({
    id: z.string(),
    name: z.string(),
    reached: z.boolean(),
    blockedBy: z.array(z.string()),
    final: z.enum(milestoneFinals).optional(),
    explanation: z.string(),
  })
  .meta({ id: "MilestoneEvaluation" });
export type MilestoneEvaluation = z.infer<typeof MilestoneEvaluation>;

/**
 * A Condition on the Case (2; docs/case-model.md, Evaluation): the decider's text, the Requirement
 * it was set on, whom it asks to provide and to verify as words, what it blocks, and where it
 * stands, said as one sentence.
 */
export const ConditionEvaluation = z
  .object({
    id: z.string(),
    text: z.string(),
    requirementId: z.string(),
    owner: z.string().nullable(),
    verifier: z.string().nullable(),
    blocks: ConditionSpec.shape.blocks,
    status: z.enum(["open", "met", "withdrawn", "ended"]),
    sentence: z.string(),
  })
  .meta({ id: "ConditionEvaluation" });
export type ConditionEvaluation = z.infer<typeof ConditionEvaluation>;

export const Action = z
  .object({
    command: z.string(),
    requirementId: z.string().optional(),
    decisionId: z.string().optional(),
    outcomes: z.array(z.string()).optional(),
    authority: authorityEnum().optional(),
    /** The Requirement's name, where the Case does not show it: a discretionary one not yet added. */
    name: z.string().optional(),
    /** On `claim-assignment` (2): giving back the reader's own claim, not taking one. */
    release: z.literal(true).optional(),
    /** On `decide` and `reconfirm` (2): the Actor the reader decides for under a delegation in force. */
    onBehalfOf: z.string().optional(),
  })
  .meta({ id: "Action" });
export type Action = z.infer<typeof Action>;

/** The evaluation of one Case (docs/case-model.md, Evaluation); what `get-case` returns. */
export const Evaluation = z
  .object({
    requirements: z.array(RequirementEvaluation),
    /** The Conditions set on the Case (2), in the order set; absent when none. */
    conditions: z.array(ConditionEvaluation).optional(),
    stages: z.array(StageEvaluation),
    milestones: z.array(MilestoneEvaluation),
    ended: z
      .object({ state: z.enum(finalStates), reason: z.string().optional(), at: z.string() })
      .optional(),
    blockers: z.array(z.string()),
    /**
     * The blockers less what the headline says, the root cause first: what "Where it stands" shows
     * under the headline. Empty when the headline says it all; absent once the Case has ended.
     */
    whereItStands: since(z.array(z.string()).optional(), "2026-10-21"),
    /**
     * Who the Case waits on and for what, addressed to the reader: "Waiting on you for Approval."
     * Null once it has ended.
     */
    headline: z.string().nullable(),
    /** The Requirements waiting on the reader. */
    waitingOnYou: z.array(z.string()),
    actions: z.array(Action),
  })
  .meta({ id: "Evaluation" });
export type Evaluation = z.infer<typeof Evaluation>;
