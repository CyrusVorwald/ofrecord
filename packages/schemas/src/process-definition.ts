import { z } from "zod";

/**
 * Phase 1 Process definition (docs/process-definition.md, Schema). Objects are strict so every
 * field marked Phase 2 or 3 in the document is rejected with a message naming it. Defaults are
 * applied by the engine at verification and evaluation, never here, so a saved definition is
 * exactly what the author wrote.
 */
export const requirementKinds = ["review", "approval", "submission", "acknowledgement"] as const;
export const enforcements = ["mandatory", "standard"] as const;
export type Enforcement = (typeof enforcements)[number];
export const outcomeEffects = ["satisfies", "returns", "rejects"] as const;
export type OutcomeEffect = (typeof outcomeEffects)[number];
export const impactEffects = ["reconfirm", "keep"] as const;
export type ImpactEffect = (typeof impactEffects)[number];
export const comparisons = ["<", "<=", ">", ">="] as const;
/** How a final Milestone ends a Case; a rejection ends it without one. */
export const milestoneFinals = ["approved", "closed"] as const;
export type MilestoneFinal = (typeof milestoneFinals)[number];

export const Literal = z.union([z.number(), z.string(), z.boolean(), z.null()]);
export type Literal = z.infer<typeof Literal>;

export const UnaryTest = z.union([
  Literal,
  z.strictObject({ op: z.enum(comparisons), value: Literal }),
]);
export type UnaryTest = z.infer<typeof UnaryTest>;

export const UnaryTests = z.union([
  z.literal("-"),
  z.array(UnaryTest).min(1),
  z.strictObject({ not: z.array(UnaryTest).min(1) }),
]);
export type UnaryTests = z.infer<typeof UnaryTests>;

export const Test = z.strictObject({
  attribute: z.string().min(1, "Choose an attribute."),
  is: UnaryTests,
});
export type Test = z.infer<typeof Test>;

export const Applicability = z.strictObject({ all: z.array(Test).min(1) });
export type Applicability = z.infer<typeof Applicability>;

export const Satisfaction = z.union([
  z.strictObject({ any: z.literal(true) }),
  z.strictObject({ all: z.literal(true) }),
  z.strictObject({ atLeast: z.number().int().min(1) }),
]);
export type Satisfaction = z.infer<typeof Satisfaction>;

export const AssignmentPolicy = z.union(
  [
    z.strictObject({ role: z.string().min(1, "Choose a role.") }),
    z.strictObject({ members: z.array(z.string().min(1)) }),
  ],
  { error: "Choose a role." },
);
export type AssignmentPolicy = z.infer<typeof AssignmentPolicy>;

export const Outcome = z.strictObject({
  name: z.string().min(1),
  effect: z.enum(outcomeEffects),
  returns: z.array(z.string().min(1)).optional(),
});
export type Outcome = z.infer<typeof Outcome>;

export const DocumentRequirement = z.strictObject({
  type: z.string().min(1),
  min: z.number().int().min(1).optional(),
  role: z.string().min(1).optional(),
});
export type DocumentRequirement = z.infer<typeof DocumentRequirement>;

export const Requirement = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1, "Enter a name."),
  kind: z.enum(requirementKinds),
  description: z.string().optional(),
  appliesWhen: Applicability.optional(),
  dependsOn: z.array(z.string().min(1)).optional(),
  satisfiedBy: Satisfaction,
  assignment: AssignmentPolicy,
  requires: z
    .strictObject({
      documents: z.array(DocumentRequirement).optional(),
      evidence: z.strictObject({ min: z.number().int().min(1) }).optional(),
    })
    .optional(),
  cites: z.array(z.string().min(1)).optional(),
  distinctFrom: z.array(z.string().min(1)).optional(),
  enforcement: z.enum(enforcements).optional(),
  discretionary: z.boolean().optional(),
  outcomes: z.array(Outcome).min(1).optional(),
  reassignableByAssignee: z.boolean().optional(),
  deadlineHours: z.number().positive("A deadline is a number of hours above 0.").optional(),
  requireSignIn: z.boolean().optional(),
});
export type Requirement = z.infer<typeof Requirement>;

export const Stage = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1, "Enter a name."),
  requirements: z.array(z.string().min(1)),
  entersWhen: z.string().min(1).optional(),
  completesAt: z.string().min(1, "Choose a milestone."),
});
export type Stage = z.infer<typeof Stage>;

export const Milestone = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1, "Enter a name."),
  requires: z.array(z.string().min(1)),
  final: z.enum(milestoneFinals).optional(),
});
export type Milestone = z.infer<typeof Milestone>;

const ImpactTriggers = {
  onEvidenceSuperseded: z.enum(impactEffects).optional(),
  onFactChange: z.enum(impactEffects).optional(),
  onDependencyReopen: z.enum(impactEffects).optional(),
};

export const ImpactPolicy = z.strictObject({
  ...ImpactTriggers,
  perRequirement: z.record(z.string(), z.strictObject(ImpactTriggers)).optional(),
});
export type ImpactPolicy = z.infer<typeof ImpactPolicy>;

export const ProcessDefinition = z
  .strictObject({
    schemaVersion: z.literal(2),
    name: z.string().min(1),
    description: z.string().optional(),
    intake: z.string().min(1, "Choose an intake form."),
    requirements: z.array(Requirement),
    stages: z.array(Stage).optional(),
    milestones: z.array(Milestone),
    impact: ImpactPolicy.optional(),
  })
  .meta({ id: "ProcessDefinition" });
export type ProcessDefinition = z.infer<typeof ProcessDefinition>;
