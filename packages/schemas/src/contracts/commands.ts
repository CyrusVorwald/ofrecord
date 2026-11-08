import { z } from "zod";
import { commandBodies, StartCase } from "../commands.ts";
import { Difference } from "../difference.ts";
import { Evaluation } from "../evaluation.ts";
import { answeredInstant, rowId } from "../inputs.ts";
import { contract, type OperationDefinition } from "../registry.ts";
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
  /**
   * The callback a `start-case` from an App named (ADR 0014, section 3): its id, which
   * `cancel-case-callback` takes and each message it is sent carries, and when it expires.
   */
  callback: z.object({ id: z.string(), expires_at: answeredInstant }).optional(),
  /**
   * For a `start-case` that submitted (wave 7): whom the case went to, the engine's sentence for
   * its toast, "Sent to Rowan Reviewer for Budget review."; null when it waits on no one else.
   */
  sent: z.string().nullable().optional(),
  /**
   * For a decision (wave 7, daily review R2-S4): what it did to the decider's own Inbox row of the
   * case, `done` when nothing on it still waits on them, else `read`; absent for anything else.
   */
  inbox: z.enum(["done", "read"]).optional(),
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
  input: StartCase.extend({ project_id: rowId }),
  output: CommandOutput,
  status: 201,
  permissions: ["project.write"],
  overridesChecks: true,
  confirmation: "Starting a case under {process} {difference} {overrides}",
  errors: [
    "check-held",
    "check-stale",
    "process-archived",
    "project-archived",
    "evidence-missing",
    "type-not-needed",
    "upload-missing",
    "upload-confirmed",
    "submit-not-asked",
  ],
  description:
    "Starts a case from a record and an intake form response, or from inline values that create both. With files, binds each uploaded file where it belongs; with submit, also submits what the starter is asked, all in one transaction: nothing is made if any part is refused.",
});

/** A command on a Case that exists: every one but `start-case`. */
export type CaseCommandName = Exclude<keyof typeof commandBodies, "start-case">;

/** The Case a command runs on and the version last seen. */
export const CaseCommandEnvelope = z.object({
  project_id: rowId,
  case_id: rowId,
  expected_version: z.int().optional(),
});

/** A command's input: its body, with its checks, and the envelope. */
const commandInput = <B extends z.ZodRawShape>(body: z.ZodObject<B>) =>
  body.extend(CaseCommandEnvelope.shape);

/**
 * Declares one command's contract once, all bound the same way (docs/api-surface.md, Processes and
 * Cases): its body is its entry in `commandBodies`, sent beside the Case's path fields.
 */
function commandContract<const N extends CaseCommandName>(
  spec: { name: N; tier: 2 | 3 | 4; confirmation: string } & Pick<
    OperationDefinition,
    | "since"
    | "tierByRequirementKind"
    | "overridesChecks"
    | "versioned"
    | "permissions"
    | "destructive"
    | "errors"
    | "description"
  >,
) {
  const body = commandBodies[spec.name] as z.ZodObject<(typeof commandBodies)[N]["shape"]>;
  return contract({
    ...spec,
    group: "cases",
    kind: "command",
    method: "POST",
    path: `/projects/{project_id}/cases/{case_id}/${spec.name}`,
    input: commandInput(body),
    output: CommandOutput,
    // No case of an archived Project changes (DECISIONS.md).
    errors: [...(spec.errors ?? []), "project-archived"],
  });
}
export type CommandContract<N extends CaseCommandName> = ReturnType<typeof commandContract<N>>;

export const decide = commandContract({
  name: "decide",
  versioned: true,
  tier: 4,
  tierByRequirementKind: true,
  overridesChecks: true,
  permissions: ["project.assignments.complete"],
  confirmation: "{outcome} {difference} {overrides}",
  description:
    "Records a decision on a step: the outcome, the reason (`rationale`), and the evidence cited. With `on_behalf_of`, a delegate decides for the member who delegated to them. An outcome that satisfies with a condition takes the condition's text (`condition_text`) and asks its owner to provide it.",
  errors: [
    "completed-by-operation",
    "not-a-person",
    "not-permitted",
    "not-eligible",
    "no-delegation",
    "separation-of-duties",
    "already-decided",
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "blocked",
    "unknown-outcome",
    "vetoed",
    "rationale-required",
    "condition-required",
    "condition-unexpected",
    "evidence-unknown",
    "evidence-replaced",
    "evidence-missing",
    "no-policy-version",
    "case-ended",
    "check-held",
    "check-stale",
    "concerns-unseen",
    "checks-running",
  ],
});

export const reconfirm = commandContract({
  name: "reconfirm",
  versioned: true,
  tier: 4,
  tierByRequirementKind: true,
  permissions: ["project.assignments.complete"],
  confirmation: "Reconfirming the decision on {requirement} {difference}",
  description:
    "Affirms an earlier decision against the current evidence. With `on_behalf_of`, a delegate reconfirms for the member who delegated to them.",
  errors: [
    "unknown-decision",
    "unknown-requirement",
    "reconfirm-not-needed",
    "decision-superseded",
    "requirement-removed",
    "not-open",
    "blocked",
    "no-policy-version",
    "not-a-person",
    "not-permitted",
    "not-eligible",
    "no-delegation",
    "separation-of-duties",
    "already-decided",
    "case-ended",
  ],
});

export const addEvidence = commandContract({
  name: "add-evidence",
  tier: 2,
  permissions: ["project.write"],
  confirmation: "Adding {document} {difference}",
  description:
    "Adds a ready document version or a form response to the case as evidence, optionally toward a step in a role. Or adds a file uploaded through create-upload toward a step: the server records and processes it, and makes it a new document in the first entry of its type still short, or a new version of the document already added there. Answers the case and what changed.",
  errors: [
    "not-permitted",
    "not-eligible",
    "evidence-target-closed",
    "evidence-already-added",
    "evidence-full",
    "version-not-ready",
    "document-archived",
    "case-ended",
    "unknown-requirement",
    "requirement-removed",
    "type-not-needed",
    "upload-missing",
    "upload-confirmed",
  ],
});

export const setFact = commandContract({
  name: "set-fact",
  versioned: true,
  tier: 2,
  permissions: ["project.write"],
  confirmation: "Changing {attribute} {difference}",
  description: "Changes a case attribute value. Answers the case and what changed.",
  errors: ["not-permitted", "unknown-attribute", "record-attribute", "case-ended"],
});

export const addRequirement = commandContract({
  name: "add-requirement",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Adding {requirement} {difference}",
  description:
    "Adds a step to the case: a discretionary one by id, or an inline definition verified like a saved one.",
  errors: [
    "not-permitted",
    "already-present",
    "requirement-unnamed",
    "not-discretionary",
    "invalid-requirement",
    "reason-required",
    "case-ended",
  ],
});

export const removeRequirement = commandContract({
  name: "remove-requirement",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Removing {requirement} {difference}",
  description:
    "Removes a step from the case; a mandatory, strict, or vetoed step cannot be removed.",
  destructive: true,
  errors: [
    "not-permitted",
    "unknown-requirement",
    "requirement-removed",
    "mandatory",
    "vetoed",
    "blocked",
    "separation-of-duties",
    "reason-required",
    "case-ended",
  ],
});

export const waiveRequirement = commandContract({
  name: "waive-requirement",
  versioned: true,
  tier: 4,
  permissions: ["project.waive"],
  confirmation: "Waiving {requirement} {difference} Reason: {reason}.",
  description:
    "Excuses a step by authority, with a reason; someone separation of duties keeps from deciding it cannot, unless an organization owner, which is audited.",
  errors: [
    "not-permitted",
    "unknown-requirement",
    "requirement-removed",
    "waive-blocked",
    "not-open",
    "mandatory",
    "vetoed",
    "separation-of-duties",
    "reason-required",
    "case-ended",
  ],
});

export const overrideVeto = commandContract({
  name: "override-veto",
  versioned: true,
  tier: 4,
  permissions: ["project.override"],
  confirmation: "Overriding the veto on {requirement} {difference} Reason: {reason}.",
  description:
    "Sets aside the veto on a step, with a reason; a person's act. The step then stands by its other decisions.",
  errors: [
    "not-permitted",
    "not-a-person",
    "unknown-requirement",
    "requirement-removed",
    "not-vetoed",
    "separation-of-duties",
    "reason-required",
    "case-ended",
  ],
});

export const reassign = commandContract({
  name: "reassign",
  tier: 2,
  permissions: ["project.assignments.manage"],
  confirmation: "Reassigning {requirement} changes only who is asked.",
  description: "Changes who is asked to act on a step, without touching decisions.",
  errors: [
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "reassign-not-eligible",
    "reassign-barred",
    "reassign-no-one",
    "reassign-all",
    "reassign-not-allowed",
    "case-ended",
  ],
});

export const claimAssignment = commandContract({
  name: "claim-assignment",
  tier: 2,
  permissions: ["project.assignments.complete"],
  confirmation: "{act} {requirement} changes only who is asked.",
  description:
    "Assigns to the caller an open assignment shared among the people asked under an any rule, with `release` unassigns one the caller assigned themselves, or with `aside` steps the caller aside so it asks only the others. Recorded as a reassignment.",
  errors: [
    "not-permitted",
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "blocked",
    "not-eligible",
    "reassign-barred",
    "claim-shared",
    "already-assigned",
    "not-claimed",
    "only-you",
    "aside-not-asked",
    "aside-too-few",
    "case-ended",
  ],
});

export const reopenRequirement = commandContract({
  name: "reopen-requirement",
  versioned: true,
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Reopening {requirement} {difference}",
  description: "Reopens a satisfied, waived, or vetoed step; its decisions are superseded.",
  errors: [
    "not-permitted",
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "reason-required",
    "case-ended",
  ],
});

export const closeCase = commandContract({
  name: "close-case",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Closing {case} ends it as closed. Reason: {reason}.",
  description: "Ends the case as closed, with a reason.",
  destructive: true,
  errors: ["not-permitted", "reason-required", "close-blocked", "case-ended"],
});

export const reopenCase = commandContract({
  name: "reopen-case",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Reopening {case} {difference} Reason: {reason}.",
  description:
    "Returns an ended case to active, with a reason. Attributes that changed while it was ended are recorded as changed.",
  errors: ["not-permitted", "reason-required", "not-ended"],
});

export const migrateCase = commandContract({
  name: "migrate-case",
  tier: 3,
  permissions: ["project.route"],
  confirmation: "Moving {case} to version {version} of its process {difference}",
  description: "Applies a newer process version's difference to the case. Preview first.",
  errors: ["not-permitted", "not-newer", "condition-blocks-missing", "case-ended"],
});

/**
 * Ramp's Remind (wave 7, CL-3): tells the people a requirement waits on that it still does, by a
 * notice now, recorded on the case. Whoever started the case or someone who manages assignments,
 * once a day, apart from the scheduled reminders and their cap (DECISIONS.md). A dry run names whom
 * it would remind.
 */
export const remind = commandContract({
  name: "remind",
  tier: 2,
  permissions: ["project.read"],
  confirmation: "Reminding {recipients} about {requirement} sends a notice now.",
  description:
    "Reminds the people an open step waits on, with a notice now, recorded on the case. Whoever started the case or someone who manages assignments may, each once a day for each step; it does not count against the scheduled reminders or change when they are sent. People asked by a role are named by the role, never by its members, and the person reminding is never told or named. A dry run names whom it would remind.",
  errors: [
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "remind-not-allowed",
    "remind-no-one",
    "remind-too-soon",
    "case-ended",
  ],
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
  overrideVeto,
  reassign,
  claimAssignment,
  reopenRequirement,
  closeCase,
  reopenCase,
  migrateCase,
  remind,
];
