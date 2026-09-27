import { z } from "zod";
import { commandBodies, StartCase } from "../commands.ts";
import { Difference } from "../difference.ts";
import { Evaluation } from "../evaluation.ts";
import { rowId } from "../inputs.ts";
import { contract } from "../registry.ts";
import { CaseDetail } from "./cases.ts";

/**
 * What every command answers with (docs/api-surface.md, `decide`): the Case as `get-case` answers
 * it, the history id, the transaction id, and the difference; the ids are null when the command
 * recorded nothing.
 */
export const CommandResult = CaseDetail.extend({
  history_id: z.string().nullable(),
  xid: z.string().nullable(),
  difference: Difference,
}).meta({ id: "CommandResult" });

/** A `dry_run`: the difference and the confirmation text; nothing written. */
export const PreviewResult = z
  .object({
    dry_run: z.literal(true),
    before: Evaluation,
    after: Evaluation,
    difference: Difference,
    confirmation: z.string(),
  })
  .meta({ id: "PreviewResult" });

export const CommandOutput = z.union([PreviewResult, CommandResult]).meta({ id: "CommandOutput" });

/**
 * `start-case` (docs/api-surface.md): a Record id or inline values, and an intake response id or
 * inline intake values.
 */
export const startCase = contract({
  name: "start-case",
  group: "cases",
  kind: "command",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/cases",
  input: z.object({ project_id: rowId }).extend(StartCase.shape),
  output: CommandOutput,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Start a case under {process}. {difference}",
  phase: 1,
  description:
    "Starts a case from a record and an intake form response, or from inline values that create both.",
});

/** A command on a Case that exists: every one but `start-case`. */
export type CaseCommandName = Exclude<keyof typeof commandBodies, "start-case">;

/** A command's input: the Case it runs on, the version the caller last saw, and its body. */
const commandInput = <B extends z.ZodRawShape>(body: z.ZodObject<B>) =>
  z
    .object({
      project_id: rowId,
      case_id: rowId,
      expected_version: z.number().int().optional(),
    })
    .extend(body.shape);
type CommandInput<N extends CaseCommandName> = ReturnType<
  typeof commandInput<(typeof commandBodies)[N]["shape"]>
>;

/**
 * Declares one command's contract once, all bound the same way (docs/api-surface.md, Processes and
 * Cases): its body is its entry in `commandBodies`, sent beside the Case's path fields.
 */
export function commandContract<const N extends CaseCommandName>(spec: {
  name: N;
  tier: 2 | 3 | 4;
  tierByRequirementKind?: true;
  permissions: readonly string[];
  confirmation: string;
  description: string;
  destructive?: true;
  errors?: readonly string[];
}) {
  const body = commandBodies[spec.name] as z.ZodObject<(typeof commandBodies)[N]["shape"]>;
  return contract({
    name: spec.name,
    group: "cases",
    kind: "command",
    tier: spec.tier,
    ...(spec.tierByRequirementKind ? { tierByRequirementKind: true as const } : {}),
    method: "POST",
    path: `/projects/{project_id}/cases/{case_id}/${spec.name}`,
    input: commandInput(body) as CommandInput<N>,
    output: CommandOutput,
    permissions: spec.permissions,
    confirmation: spec.confirmation,
    ...(spec.destructive ? { destructive: true as const } : {}),
    errors: spec.errors ?? [],
    phase: 1,
    description: spec.description,
  });
}
export type CommandContract<N extends CaseCommandName> = ReturnType<typeof commandContract<N>>;

export const decide = commandContract({
  name: "decide",
  tier: 4,
  tierByRequirementKind: true,
  permissions: ["project.assignments.complete"],
  confirmation: "Choose {outcome} on {requirement} for {case}. {difference}",
  description:
    "Records a decision on a requirement: the outcome, the reason (`rationale`), and the evidence cited.",
  errors: [
    "not-permitted",
    "not-eligible",
    "separation-of-duties",
    "unknown-requirement",
    "not-open",
    "blocked",
    "unknown-outcome",
    "rationale-required",
    "evidence-replaced",
    "evidence-unknown",
    "evidence-missing",
    "no-policy-version",
    "case-ended",
  ],
});

export const reconfirm = commandContract({
  name: "reconfirm",
  tier: 4,
  tierByRequirementKind: true,
  permissions: ["project.assignments.complete"],
  confirmation: "Reconfirm the decision on {requirement} for {case}.",
  description: "Affirms an earlier decision against the current evidence.",
  errors: [
    "unknown-decision",
    "reconfirm-not-needed",
    "decision-superseded",
    "not-eligible",
    "case-ended",
  ],
});

export const addEvidence = commandContract({
  name: "add-evidence",
  tier: 2,
  permissions: ["project.write"],
  confirmation: "Add {document} to {case}. {difference}",
  description:
    "Adds a ready document version or a form response to the case as evidence, optionally toward a requirement in a role. Returns the impact preview.",
  errors: ["evidence-target-closed", "version-not-ready", "document-archived", "case-ended"],
});

export const setFact = commandContract({
  name: "set-fact",
  tier: 2,
  permissions: ["project.write"],
  confirmation: "Change {attribute} on {case}. {difference}",
  description: "Changes a case attribute value. Returns the impact preview.",
  errors: ["unknown-attribute", "record-attribute", "case-ended"],
});

export const addRequirement = commandContract({
  name: "add-requirement",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Add {requirement} to {case}. {difference}",
  description:
    "Adds a requirement to the case: a discretionary one by id, or an inline definition verified like a saved one.",
  errors: [
    "not-permitted",
    "already-present",
    "requirement-unnamed",
    "not-discretionary",
    "invalid-requirement",
    "case-ended",
  ],
});

export const removeRequirement = commandContract({
  name: "remove-requirement",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Remove {requirement} from {case}. {difference}",
  description: "Removes a requirement from the case; mandatory requirements cannot be removed.",
  destructive: true,
  errors: ["not-permitted", "unknown-requirement", "mandatory", "case-ended"],
});

export const waiveRequirement = commandContract({
  name: "waive-requirement",
  tier: 4,
  permissions: ["project.waive"],
  confirmation: "Waive {requirement} on {case}: {reason}. {difference}",
  description: "Excuses a requirement by authority, with a reason.",
  errors: ["not-permitted", "unknown-requirement", "waive-blocked", "case-ended"],
});

export const reassign = commandContract({
  name: "reassign",
  tier: 2,
  permissions: ["project.assignments.manage"],
  confirmation: "Reassign {requirement} on {case}.",
  description: "Changes who is asked to act on a requirement, without touching decisions.",
  errors: [
    "reassign-not-eligible",
    "reassign-no-one",
    "reassign-all",
    "reassign-not-allowed",
    "case-ended",
  ],
});

export const reopenRequirement = commandContract({
  name: "reopen-requirement",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Reopen {requirement} on {case}. {difference}",
  description: "Reopens a satisfied, waived, or vetoed requirement; its decisions are superseded.",
  errors: ["not-permitted", "unknown-requirement", "not-open", "case-ended"],
});

export const closeCase = commandContract({
  name: "close-case",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Close {case}: {reason}.",
  description: "Ends the case as closed, with a reason.",
  destructive: true,
  errors: ["not-permitted", "close-blocked", "case-ended"],
});

export const migrateCase = commandContract({
  name: "migrate-case",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Move {case} to version {version} of its process. {difference}",
  description: "Applies a newer process version's difference to the case. Preview first.",
  errors: ["not-permitted", "not-newer", "case-ended"],
});

export const commandContracts = [
  startCase,
  decide,
  reconfirm,
  addEvidence,
  setFact,
  addRequirement,
  removeRequirement,
  waiveRequirement,
  reassign,
  reopenRequirement,
  closeCase,
  migrateCase,
];
