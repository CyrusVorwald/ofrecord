import { z } from "zod";
import { since } from "./api-versions.ts";
import { boundedRecord } from "./bounded.ts";
import { documentName, instantOf, named, rowId, written } from "./inputs.ts";
import {
  ASKS_MAX,
  CHECK_REASON_MAX,
  COMMENT_MAX,
  EVIDENCE_PER_CASE_MAX,
  IDS_MAX,
  VALUES_MAX,
} from "./limits.ts";
import { checkOverrideReasonKinds, INTAKE_FILES_MAX, typeSources } from "./lists.ts";
import { NewRequirement } from "./process-definition.ts";
import { NewReturnAsk } from "./return-asks.ts";

// Request bodies for the Phase 1 commands (docs/api-surface.md). Field names are the wire names.

export const evidenceKinds = ["document", "form_response"] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];

const rationale = written(COMMENT_MAX, "reason");
const reason = rationale.min(1, "Enter a reason.");
// Each field says what it wants, absent or of the wrong type, in place of zod's own words.
const requirementId = z.string({ error: "Choose a step." });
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
    error: "Enter a reason.",
  });
const checkOverrides = z.array(CheckOverride, { error: giveReasons }).min(1).max(100).optional();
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

/** The file's name as it came; the server removes control characters and cuts it to 255. */
const originalName = z.string({ error: "Enter the file's name." }).min(1, "Enter the file's name.");

/** Where a file's document type came from, and the Check run that proposed it (wave 7). */
const typeSourceOf = {
  type_source: z.enum(typeSources, { error: "Say where the document type came from." }),
  check_run_id: rowId.optional(),
};

/**
 * A file a new case's form took (wave 7): an upload of the starter's (`create-upload`), its type,
 * where the type came from, and the Document's name, the file's own when absent.
 */
const StartFile = z
  .strictObject(
    {
      file_id: rowId,
      original_name: originalName,
      document_type_slug: z
        .string({ error: "Choose a document type." })
        .min(1, "Choose a document type."),
      ...typeSourceOf,
      name: documentName.optional(),
    },
    { error: "Give each file's upload id, name, and type." },
  )
  .refine((f) => !f.check_run_id || f.type_source === "check", {
    path: ["check_run_id"],
    error: "Only a type a check proposed names its run.",
  });

/** A Record id or inline values; an intake response id or inline intake values (docs/api-surface.md). */
export const StartCase = z
  .strictObject({
    process_id: rowId,
    record_id: rowId.optional(),
    values: boundedRecord(z.string(), z.unknown(), VALUES_MAX, {
      error: "Give the values by attribute.",
    }).optional(),
    intake_form_response_id: rowId.optional(),
    intake_values: boundedRecord(z.string(), z.unknown(), VALUES_MAX, {
      error: "Give the intake values by field.",
    }).optional(),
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
    /**
     * Files the form took (wave 7), each bound where the engine's `fileTarget` puts it toward the
     * submission the starter is asked, in the same transaction as the start.
     */
    files: since(
      z
        .array(StartFile, { error: "Give the files as a list." })
        .max(INTAKE_FILES_MAX, `A new case takes at most ${INTAKE_FILES_MAX} files.`)
        .optional(),
      "2026-10-21",
    ),
    /**
     * Also submit (wave 7): decide the submission the starter is asked with its satisfying Outcome
     * once the files are bound, all or nothing; refused when the starter is asked none.
     */
    submit: since(z.boolean({ error: "Choose whether to submit it." }).optional(), "2026-10-21"),
    /**
     * Where an intake value came from when the person took it from a document (wave 7): by field
     * slug, the Check run whose reading they accepted. Kept only when the run is the caller's, of
     * a value Check comparing that field, and found that very value.
     */
    intake_sources: since(
      boundedRecord(z.string(), z.strictObject({ check_run_id: rowId }), VALUES_MAX, {
        error: "Give where each taken value came from, by field.",
      }).optional(),
      "2026-10-21",
    ),
  })
  .refine((b) => !(b.record_id && b.values), {
    path: ["values"],
    error: "Give a record or new values, not both.",
  })
  .refine((b) => !b.intake_form_response_id !== !b.intake_values, {
    path: ["intake_values"],
    error: "Give an intake form response or intake values.",
  });

export const Decide = z.strictObject({
  requirement_id: requirementId,
  outcome: z.string({ error: "Choose an outcome." }),
  rationale: rationale.optional(),
  /** The items the caller was shown; the service cites the current ones and refuses when these differ. */
  evidence_ids: z
    .array(rowId, { error: "Choose the evidence to cite." })
    .max(EVIDENCE_PER_CASE_MAX, `A case holds at most ${EVIDENCE_PER_CASE_MAX} evidence items.`)
    .optional(),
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
  /**
   * The check runs whose concerns the caller was shown beside this decision (clarity critique,
   * decider). Given, an Outcome that completes a step other than a submission is refused while the
   * case holds a concern not among them (`concerns-unseen`) or a check on its files still runs
   * (`checks-running`), each judged under the case's lock. Left out, nothing is held: a caller
   * reads the concerns in `get-case` (DECISIONS.md).
   */
  concerns_seen: since(
    z
      .array(rowId, { error: "Name the check runs you were shown." })
      .max(EVIDENCE_PER_CASE_MAX, `At most ${EVIDENCE_PER_CASE_MAX} check runs.`)
      .optional(),
    "2026-10-21",
  ),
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
    original_name: originalName.optional(),
    /** The new Document's name, the file's own when absent; a new Version keeps its Document's. */
    name: documentName.optional(),
    requirement_id: requirementId.optional(),
    role: z.string({ error: "Choose a role." }).optional(),
    /** For an uploaded file: where its document type came from (wave 7). */
    type_source: since(typeSourceOf.type_source.optional(), "2026-10-21"),
    check_run_id: since(typeSourceOf.check_run_id, "2026-10-21"),
    /**
     * For an uploaded file of a type already on the requirement: a new document beside it, where
     * the file would otherwise become its new version (wave 7); the person chooses one or the other.
     */
    as_new: since(
      z.boolean({ error: "Choose whether to add it as a new document." }).optional(),
      "2026-10-21",
    ),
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
    if (!b.requirement_id) at("requirement_id", "Choose a step.");
    if (b.role) at("role", "An uploaded file takes no role.");
    if (b.check_run_id && b.type_source !== "check")
      at("check_run_id", "Only a type a check proposed names its run.");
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
    "Choose a step or describe a new one, not both.",
  );

/** Removing, waiving, reopening, or overriding the veto on a Requirement: which one, and why. */
const requirementWithReason = z.strictObject({ requirement_id: requirementId, reason });
const Reassign = z.strictObject({
  requirement_id: requirementId,
  assignee_actor_ids: z
    .array(rowId, { error: "Choose the people to ask, or null." })
    .max(IDS_MAX)
    .nullable(),
});
/** Taking an open pool Assignment, or with `release` giving back one's own claim (2). */
const ClaimAssignment = z.strictObject({
  requirement_id: requirementId,
  release: z.boolean({ error: "Choose whether to release it." }).optional(),
  /**
   * Steps the caller aside (wave 7, outside O25): the Requirement waits on the others it asks, and
   * no longer on the caller, as a reassignment; refused when no one else is asked.
   */
  aside: since(z.boolean({ error: "Choose whether to step aside." }).optional(), "2026-10-21"),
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
