import { z } from "zod";
import { authorities } from "./actors.ts";
import { enforcements, milestoneFinals, requirementKinds } from "./process-definition.ts";

/** The evaluation of one Case (docs/case-model.md, Evaluation); what `get-case` returns. */
export const requirementStatuses = [
  "not_applicable",
  "blocked",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "needs_reconfirmation",
  "withdrawn",
] as const;
export type RequirementStatus = (typeof requirementStatuses)[number];

export const requirementOrigins = ["definition", "added", "condition"] as const;
export const stageStatuses = ["not_entered", "active", "complete"] as const;
export const finalStates = ["approved", "closed", "rejected"] as const;
export type FinalState = (typeof finalStates)[number];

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

export const Remaining = z
  .object({
    needed: z.number().int(),
    decided: z.number().int(),
    pending: z.number().int(),
    sentence: z.string(),
  })
  .meta({ id: "Remaining" });
export type Remaining = z.infer<typeof Remaining>;

export const EvidenceStatus = z
  .object({
    needs: z.array(z.string()),
    missing: z.array(z.string()),
    stale: z.array(z.string()),
    superseded: z.array(z.string()),
  })
  .meta({ id: "EvidenceStatus" });

export const RequirementEvaluation = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(requirementKinds),
    enforcement: z.enum(enforcements),
    origin: z.enum(requirementOrigins),
    status: z.enum(requirementStatuses),
    whyRequired: z.string(),
    blockedBy: z.array(z.string()),
    satisfiedBy: z.array(DecisionRef),
    needsReconfirmation: z.array(z.object({ decision: DecisionRef, trigger: z.string() })),
    waivedBy: z.object({ actorId: z.string(), reason: z.string(), at: z.string() }).optional(),
    changedBy: z
      .object({
        kind: z.string(),
        actorId: z.string(),
        reason: z.string().optional(),
        at: z.string(),
      })
      .optional(),
    remaining: Remaining,
    dueAt: z.string().optional(),
    overdue: z.boolean(),
    waitingOn: z.array(z.string()),
    eligible: z.array(z.string()),
    barred: z.array(z.object({ actorId: z.string(), reason: z.string() })),
    evidence: EvidenceStatus,
    outcomes: z.array(z.object({ name: z.string(), effect: z.string() })),
    explanation: z.string(),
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

export const Action = z
  .object({
    command: z.string(),
    requirementId: z.string().optional(),
    decisionId: z.string().optional(),
    outcomes: z.array(z.string()).optional(),
    authority: z.enum(authorities).optional(),
  })
  .meta({ id: "Action" });
export type Action = z.infer<typeof Action>;

export const Evaluation = z
  .object({
    requirements: z.array(RequirementEvaluation),
    stages: z.array(StageEvaluation),
    milestones: z.array(MilestoneEvaluation),
    ended: z
      .object({ state: z.enum(finalStates), reason: z.string().optional(), at: z.string() })
      .optional(),
    blockers: z.array(z.string()),
    actions: z.array(Action),
  })
  .meta({ id: "Evaluation" });
export type Evaluation = z.infer<typeof Evaluation>;
