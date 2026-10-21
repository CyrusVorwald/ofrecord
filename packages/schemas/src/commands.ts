import { z } from "zod";
import { documentName, instantOf, named, rowId, written } from "./inputs.ts";
import { ASKS_MAX, CHECK_REASON_MAX, COMMENT_MAX } from "./limits.ts";
import { checkOverrideReasonKinds } from "./lists.ts";
import { NewRequirement } from "./process-definition.ts";
import { NewReturnAsk } from "./return-asks.ts";

/** Request bodies for the Phase 1 commands (docs/api-surface.md). Field names are the wire names. */
export const evidenceKinds = ["document", "form_response"] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];

const rationale = written(COMMENT_MAX, "reason");
const reason = rationale.min(1, "Enter a reason.");
// Each field says what it wants, absent or of the wrong type, in place of zod's own words.
const requirementId = z.string({ error: "Choose a requirement." });
const giveReasons = "Give a reason for each check held.";

/**
 * A reason to submit past a held Check (A; docs/assisted-submission.md, Holding a submission): the
 * run it names, the kind, and the text, needed with `other`.
 */
const CheckOverride = z
  .strictObject(
    {
      check_run_id: rowId,
      reason_kind: z.enum(checkOverrideReasonKinds, { error: "Choose a reason." }),
      reason: written(CHECK_REASON_MAX, "reason").optional(),
    },
    { error: giveReasons },
  )
  .refine((o) => o.reason_kind !== "other" || o.reason, {
    path: ["reason"],
    message: "Enter a reason.",
  });
const checkOverrides = z.array(CheckOverride, { error: giveReasons }).min(1).max(100).optional();
/** A Record id or inline values; an intake response id or inline intake values (docs/api-surface.md). */
/** A request's reference in the system that sent it: the system, its id there, and a link back. */
const ExternalRef = z.strictObject(
  {
    source: z
      .string({ error: "Name the system the request came from." })
      .trim()
      .min(1, "Name the system the request came from.")
      .max(100, "A source is at most 100 characters."),
    id: z
      .string({ error: "Give the request's id in that system." })
      .trim()
      .min(1, "Give the request's id in that system.")
      .max(200, "An id is at most 200 characters."),
    url: z
      .url({ protocol: /^https?$/, error: "Enter a full address, such as https://example.com/1." })
      .max(2000)
      .optional(),
  },
  { error: "Give the source and the id of the request." },
);

/** Where an App's waiting system hears how the Case went, and until when. */
const CaseCallback = z.strictObject(
  {
    url: z
      .url({ protocol: /^https?$/, error: "Enter a full address, such as https://example.com/1." })
      .max(2000),
    expires_at: instantOf("Give a time with its zone.").optional(),
  },
  { error: "Give the address to call back." },
);

export const StartCase = z
  .strictObject({
    process_id: rowId,
    record_id: rowId.optional(),
    values: z
      .record(z.string(), z.unknown(), { error: "Give the values by attribute." })
      .optional(),
    intake_form_response_id: rowId.optional(),
    intake_values: z
      .record(z.string(), z.unknown(), { error: "Give the intake values by field." })
      .optional(),
    check_overrides: checkOverrides,
    /**
     * The request in the system that sent it (ADR 0014, section 3): a second `start-case` with the
     * same reference from the same App, or from a person in the same Organization, answers the
     * Case the first one started.
     */
    external_ref: ExternalRef.optional(),
    /**
     * For an App only: where to tell its waiting system how the Case went, signed with the
     * Installation's signing secret, until the Case ends or `expires_at`, whichever is first.
     */
    callback: CaseCallback.optional(),
    /**
     * For an App only: the Member the Case is filed for, whom its Role pools ask as its starter and
     * who reads it (wave 5 exploratory X-S8), as a ticket names whom a request is for.
     */
    requested_for: rowId.optional(),
  })
  .refine((b) => !(b.record_id && b.values), {
    path: ["values"],
    message: "Give a record or new values, not both.",
  })
  .refine((b) => !b.intake_form_response_id !== !b.intake_values, {
    path: ["intake_values"],
    message: "Give an intake form response or intake values.",
  });

export const Decide = z.strictObject({
  requirement_id: requirementId,
  outcome: z.string({ error: "Choose an outcome." }),
  rationale: rationale.optional(),
  /** The items the caller was shown; the service cites the current ones and refuses when these differ. */
  evidence_ids: z.array(rowId, { error: "Choose the evidence to cite." }).optional(),
  check_overrides: checkOverrides,
  /** The delegator the caller decides for, under a delegation in force (2). */
  on_behalf_of: rowId.optional(),
  /** For an Outcome that satisfies with a condition, the Condition's text (2). */
  condition_text: named("condition").optional(),
  /** On a Return, what the requester must fix (A; docs/assisted-submission.md, Return asks). */
  asks: z
    .array(NewReturnAsk, { error: "Choose what to ask." })
    .max(ASKS_MAX, `A return carries at most ${ASKS_MAX} asks.`)
    .optional(),
});

const Reconfirm = z.strictObject({ decision_id: rowId, on_behalf_of: rowId.optional() });

/**
 * A ready Version, a form response, or an uploaded file (`file_id` from `create-upload`), which
 * needs its type, the file's own name, and the requirement, and takes no role; each problem at its
 * field.
 */
export const AddEvidence = z
  .strictObject({
    kind: z.enum(evidenceKinds, { error: "Choose a document or a form response." }),
    document_version_id: rowId.optional(),
    form_response_id: rowId.optional(),
    file_id: rowId.optional(),
    document_type_slug: z.string({ error: "Choose a document type." }).optional(),
    /** The file's name as it came; the server removes control characters and cuts it to 255. */
    original_name: z
      .string({ error: "Enter the file's name." })
      .min(1, "Enter the file's name.")
      .optional(),
    /** The new Document's name, the file's own when absent; a new Version keeps its Document's. */
    name: documentName.optional(),
    requirement_id: requirementId.optional(),
    role: z.string({ error: "Choose a role." }).optional(),
  })
  .superRefine((b, ctx) => {
    const at = (field: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [field], message });
    if (b.kind === "form_response" && !b.form_response_id)
      at("form_response_id", "Name the form response to add.");
    if (b.kind === "document" && !b.file_id && !b.document_version_id)
      at("document_version_id", "Name the document version to add.");
    if (!b.file_id) return;
    if (!b.document_type_slug) at("document_type_slug", "Choose a document type.");
    if (b.original_name === undefined) at("original_name", "Enter the file's name.");
    if (!b.requirement_id) at("requirement_id", "Choose a requirement.");
    if (b.role) at("role", "An uploaded file takes no role.");
  });

export const SetFact = z.strictObject({
  attribute: z.string({ error: "Choose an attribute." }),
  value: z.unknown().nonoptional("Give a value, or null to clear it."),
});

export const AddRequirement = z
  .strictObject({
    requirement_id: requirementId.optional(),
    requirement: NewRequirement.optional(),
    reason,
  })
  .refine(
    (b) => !(b.requirement_id && b.requirement),
    "Choose a requirement or describe a new one, not both.",
  );

/** Removing, waiving, reopening, or overriding the veto on a Requirement: which one, and why. */
const requirementWithReason = z.strictObject({ requirement_id: requirementId, reason });
const Reassign = z.strictObject({
  requirement_id: requirementId,
  assignee_actor_ids: z.array(rowId, { error: "Choose the people to ask, or null." }).nullable(),
});
/** Taking an open pool Assignment, or with `release` giving back one's own claim (2). */
const ClaimAssignment = z.strictObject({
  requirement_id: requirementId,
  release: z.boolean({ error: "Choose whether to release it." }).optional(),
});
/** Reminding the people a Requirement waits on (wave 7, CL-3): which Requirement. */
const Remind = z.strictObject({ requirement_id: requirementId });
/** Closing or reopening a Case: why. */
const CaseWithReason = z.strictObject({ reason });
export const MigrateCase = z.strictObject({ process_version_id: rowId });

export const commandBodies = {
  "start-case": StartCase,
  decide: Decide,
  reconfirm: Reconfirm,
  "add-evidence": AddEvidence,
  "set-fact": SetFact,
  "add-requirement": AddRequirement,
  "remove-requirement": requirementWithReason,
  "waive-requirement": requirementWithReason,
  "override-veto": requirementWithReason,
  reassign: Reassign,
  "claim-assignment": ClaimAssignment,
  "reopen-requirement": requirementWithReason,
  "close-case": CaseWithReason,
  "reopen-case": CaseWithReason,
  "migrate-case": MigrateCase,
  remind: Remind,
} as const;
