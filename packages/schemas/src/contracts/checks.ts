import { z } from "zod";
import { since } from "../api-versions.ts";
import { boundedRecord } from "../bounded.ts";
import { oneFieldSet, optionalInstant, rowId, written } from "../inputs.ts";
import { COMMENT_MAX, VALUES_MAX } from "../limits.ts";
import {
  checkOverrideReasonKinds,
  checkRunAttachments,
  checkRunMoments,
  checkRunResults,
  checkUnavailableReasons,
  INTAKE_FILES_MAX,
  typeSources,
} from "../lists.ts";
import { page, pageInput } from "../pagination.ts";
import { Check, CheckInput, checkSettings, compareOps } from "../process-definition.ts";
import { contract } from "../registry.ts";
import { ReturnAskAbout } from "../return-asks.ts";

/**
 * Check runs (A; docs/assisted-submission.md, The run record and API surface). A run stores no
 * submitted text: each input names the row it read and the SHA-256 of the whole text.
 */
const RunInput = z.object({
  /** What it read: a Check's input, or what a Return may ask for, which a suggestion reads by its label. */
  read: z.union([CheckInput, z.object({ ask: ReturnAskAbout })]),
  /** `compare` is the field or fact a `value` answer is compared with, never sent. */
  source: z.enum(["form_field", "fact", "document_text", "return_reason", "label", "compare"]),
  /** The field's label, the Attribute's name, the document role or type's name, "Reason for return", or what an ask names. */
  label: z.string(),
  ref: z.object({
    form_version_id: z.string().optional(),
    form_response_id: z.string().optional(),
    attribute_value_ids: z.array(z.string()).optional(),
    document_version_ids: z.array(z.string()).optional(),
    rendition_ids: z.array(z.string()).optional(),
    decision_id: z.string().optional(),
    /** The uploads a run on a new case's form read, before any case binds them (wave 7). */
    file_ids: since(z.array(z.string()).optional(), "2026-10-21"),
  }),
  /** Null when the input has no value. */
  sha256: z.string().nullable(),
  length: z.int().nullable(),
  cut: z.boolean(),
  sent: z.boolean(),
});

/** A `value` answer compared in code: what the model found, as parsed, against the value named. */
const Compared = z.object({
  found: z.string().nullable(),
  /** The value found as a person reads it; null when none was found or it did not parse. */
  parsed: z.string().nullable(),
  /** The value compared with, as a person reads it. */
  expected: z.string().nullable(),
  op: z.enum(compareOps),
  within: z.number(),
  /** Null when nothing was compared. */
  outcome: z.boolean().nullable(),
  /** The label of the field or Attribute compared with. */
  label: z.string(),
  /**
   * The value compared was taken from the very document read (wave 7), so the run compared it with
   * itself and checked nothing: decided in code, said "Amount was taken from the quote.".
   */
  taken: since(z.boolean().optional(), "2026-10-21"),
});

export const CheckRunView = z
  .object({
    id: z.string(),
    project_id: z.string(),
    process_id: z.string(),
    process_version_id: z.string(),
    check_id: z.string(),
    check_snapshot: Check,
    attached_to: z.enum(checkRunAttachments),
    moment: z.enum(checkRunMoments),
    case_id: z.string().nullable(),
    case_requirement_id: z.string().nullable(),
    decision_id: z.string().nullable(),
    ask_id: z.string().nullable(),
    inputs: z.array(RunInput),
    input_hash: z.string(),
    /** As sent; empty when no model was called. */
    questions: z.array(z.record(z.string(), z.unknown())),
    /** As returned; null when no model answered. */
    answers: z.array(z.record(z.string(), z.unknown())).nullable(),
    /** Null, with what it answered, while the sample keeps it hidden (docs/assisted-submission.md, Sampling). */
    result: z.enum(checkRunResults).nullable(),
    unavailable_reason: z.enum(checkUnavailableReasons).nullable(),
    confidence: z.number().nullable(),
    compared: Compared.nullable(),
    steering_suspected: z.boolean(),
    setting_authored: z.enum(checkSettings),
    setting_in_force: z.enum(checkSettings),
    threshold: z.number(),
    sampled: z.boolean(),
    adapter: z.string(),
    model_name: z.string().nullable(),
    model_version: z.string().nullable(),
    input_units: z.int().nullable(),
    output_units: z.int().nullable(),
    latency_ms: z.int().nullable(),
    channel: z.string(),
    asked_by_actor_id: z.string(),
    created_at: z.string(),
    /** Display fields: the Check's name and version, and its Requirement, beside their ids. */
    check_name: z.string(),
    check_version: z.int(),
    requirement_id: z.string().nullable(),
    requirement_name: z.string().nullable(),
    /** What the requester is told, or null for nothing; the engine's sentence. */
    requester_sentence: z.string().nullable(),
    /** What the reviewer sees beside the Evidence, in order; the engine's sentences. */
    reviewer_sentences: z.array(z.string()),
    /** The reason a person gave to submit past this run, with who gave it; null when none was. */
    override: z
      .object({
        history_id: z.string(),
        actor_id: z.string(),
        actor_name: z.string(),
        reason_kind: z.enum(checkOverrideReasonKinds),
        reason: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: "CheckRunView" });
export type CheckRunView = z.output<typeof CheckRunView>;

/**
 * A Check that holds a submit, as `check-held` lists it (A; docs/assisted-submission.md, Holding a
 * submission): the run that counts, what the requester is told, and the engine's prompt for a
 * reason, null when the sentence already asks for one.
 */
export const HeldCheck = z
  .object({
    check_run_id: z.string(),
    check_id: z.string(),
    check_name: z.string(),
    requirement_id: z.string().nullable(),
    requirement_name: z.string().nullable(),
    result: z.enum(checkRunResults).extract(["concern", "unavailable"]),
    /** The ask of a Return it checks, which the sentence names; null for a Check. */
    ask_id: z.string().nullable(),
    sentence: z.string(),
    prompt: z.string().nullable(),
  })
  .meta({ id: "HeldCheck" });
export type HeldCheck = z.output<typeof HeldCheck>;

const bodyFields = [
  "process_id",
  "form",
  "values",
  "case_id",
  "requirement_id",
  "document_version_id",
] as const;
/** The fields of each body a run may have, in `bodyFields` order. */
const bodies = [
  "process_id,form,values",
  "case_id,requirement_id",
  "document_version_id",
  "case_id,document_version_id",
];
/** A run's body names a Form's draft, a Case's Requirement, or a Document Version, and one only. */
const oneBody = (v: Partial<Record<(typeof bodyFields)[number], unknown>>) =>
  bodies.includes(bodyFields.filter((k) => v[k] !== undefined).join());

/**
 * A file a new case's form holds (wave 7): an upload of the caller's, read (`read-upload`), and its
 * document type when one is set; a file with none is classified.
 */
const FormFile = z.strictObject({
  file_id: rowId,
  original_name: z.string().min(1),
  document_type_slug: z.string().min(1).optional(),
});

/** What a run over a form's files says of each (wave 7; docs/interaction-standard.md, EF-5). */
const FileAnswer = z.object({
  file_id: z.string(),
  /**
   * Its type: applied by rule (`only_type`), or proposed by its name or by a Check; null when
   * nothing decides it, the Check was unsure, or the file seems written to steer it.
   */
  type: z
    .object({
      slug: z.string(),
      source: z.enum(typeSources).exclude(["person"]),
      check_run_id: z.string().nullable(),
    })
    .nullable(),
  /** The engine's sentence when the file needs a person to look at it; else null. */
  sentence: z.string().nullable(),
});

/**
 * A value a Check read in a file, offered under a field it compares, never filled (wave 7;
 * docs/interaction-standard.md, EF-3): the field, the value as the field takes it, the engine's
 * sentence ("The quote says 1,050.00 USD."), and whether the field already holds another value.
 */
const Offer = z.object({
  field: z.string(),
  value: z.unknown(),
  sentence: z.string(),
  check_run_id: z.string(),
  file_id: z.string(),
  differs: z.boolean(),
});

export const runChecks = contract({
  name: "run-checks",
  group: "checks",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/check-runs",
  input: oneFieldSet(
    z
      .strictObject({
        project_id: rowId,
        process_id: rowId.optional(),
        /** The slug of a Form the Process's checks are attached to. */
        form: z.string().min(1).optional(),
        /** The draft values, keyed by field slug, as a response would hold them. */
        values: boundedRecord(z.string(), z.unknown(), VALUES_MAX).optional(),
        case_id: rowId.optional(),
        requirement_id: z.string().min(1).optional(),
        document_version_id: rowId.optional(),
        /**
         * With a form's draft (wave 7): the files the form holds, each classified when it has no
         * type and read by its type's checks when it has one, before any case binds them.
         */
        files: since(z.array(FormFile).max(INTAKE_FILES_MAX).optional(), "2026-10-21"),
        /** With a form's draft (wave 7): the values the person took from a file, as start-case takes them. */
        sources: since(
          boundedRecord(z.string(), z.strictObject({ check_run_id: rowId }), VALUES_MAX).optional(),
          "2026-10-21",
        ),
      })
      .refine(
        oneBody,
        "Name a process, a form, and its values; a case and a requirement; or a document version.",
      ),
    ...bodies.map((fields) => fields.split(",")),
  ),
  output: z.object({
    items: z.array(CheckRunView),
    /** The engine's sentence above the submit button. */
    summary: z.string(),
    /** With a form's files (wave 7): each file's type, as the rule, its name, or a Check gives it. */
    files: since(z.array(FileAnswer).optional(), "2026-10-21"),
    /** With a form's files (wave 7): values read in them, offered under the fields they compare. */
    offers: since(z.array(Offer).optional(), "2026-10-21"),
    /**
     * With a form's files (wave 7): the document types the case takes, the missing first, each a
     * file's type may be set to; a type taken but not asked for is not missing.
     */
    accepts: since(
      z.array(z.object({ slug: z.string(), name: z.string(), missing: z.boolean() })).optional(),
      "2026-10-21",
    ),
  }),
  permissions: ["project.write"],
  errors: [
    "upload-missing",
    "checks-unavailable",
    "checks-limited",
    "evidence-unknown",
    "version-not-ready",
    "project-archived",
  ],
  description:
    "Runs the checks on a form's draft values, on a case's requirement, or on a document version, and answers each run with its sentences. Runs over inputs that have not changed are answered as stored. Records the runs and changes nothing on a case.",
});

export const listCheckRuns = contract({
  name: "list-check-runs",
  group: "checks",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/check-runs",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId.optional(),
    requirement_id: z.string().min(1).optional(),
    check_id: z.string().min(1).optional(),
    as_of: optionalInstant,
    ...pageInput,
  }),
  output: page(CheckRunView).extend({
    /** The line shown above any result. */
    advice: z.string(),
  }),
  permissions: ["project.read"],
  description:
    "The check runs in a project, oldest first, or those of a case, a requirement, or a check, or those recorded by a time. A run on no case is listed only to the person who asked for it.",
});

export const getCheckRun = contract({
  name: "get-check-run",
  group: "checks",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/check-runs/{check_run_id}",
  input: z.strictObject({ project_id: rowId, check_run_id: rowId, as_of: optionalInstant }),
  output: CheckRunView,
  permissions: ["project.read"],
  description: "One check run with what it read, what the model answered, and its sentences.",
});

/**
 * What a Return may ask the requester to fix, as the reviewer writes its reason (A;
 * docs/assisted-submission.md, Return asks): every candidate, each with its sentence and whether a
 * run suggests it.
 */
export const suggestReturnAsks = contract({
  name: "suggest-return-asks",
  group: "checks",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/return-asks",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    requirement_id: z.string().min(1),
    outcome: z.string().min(1),
    /** The reason as drafted. */
    rationale: written(COMMENT_MAX, "reason").optional(),
  }),
  output: z.object({
    candidates: z.array(
      z.object({
        about: ReturnAskAbout,
        /** The Check's name, the document's role or type's name, or the field's label. */
        label: z.string(),
        /** The ask's sentence. */
        text: z.string(),
        suggested: z.boolean(),
        /** The run that answered for it; null when none ran. */
        check_run_id: z.string().nullable(),
      }),
    ),
    /** The engine's line above the asks. */
    line: z.string(),
  }),
  permissions: ["project.assignments.complete"],
  errors: [
    "not-a-person",
    "not-permitted",
    "not-eligible",
    "separation-of-duties",
    "unknown-requirement",
    "requirement-removed",
    "not-open",
    "blocked",
    "unknown-outcome",
    "no-policy-version",
    "case-ended",
    "checks-limited",
    "project-archived",
  ],
  description:
    "Answers what a return of a requirement may ask the requester to fix, each with its sentence, and suggests those the reason as drafted names. Records the runs and changes nothing on a case.",
});

/** What became of a submission a run rested on (A; docs/assisted-submission.md, Scoring). */
export const submissionOutcomes = [
  "returned_for_check",
  "returned_for_other_reason",
  "returned_without_asks",
  "accepted",
  "rejected",
  "open",
] as const;
export type SubmissionOutcome = (typeof submissionOutcomes)[number];

const count = z.int().nonnegative();
const counts = <const K extends readonly string[]>(keys: K) =>
  z.object(Object.fromEntries(keys.map((k) => [k, count])) as Record<K[number], typeof count>);

/**
 * A Check's figures against what people decided (docs/assisted-submission.md, Scoring): runs by
 * result, a result the sample still hides counted as hidden; each (submission, run) pair by outcome;
 * the scores; and the two rates, null when nothing is scored.
 */
export const CheckTally = z
  .object({
    runs: counts([...checkRunResults, "hidden"]),
    submissions: counts(submissionOutcomes),
    hits: count,
    misses: count,
    false_alarms: count,
    not_scored: count,
    /** Hits on a clear result, which agreement when clear reads. */
    clear_hits: count,
    /** Hits and misses that came from the sample. */
    from_sample: count,
    /** Hits over hits, misses, and false alarms. */
    accuracy: z.number().nullable(),
    /** Clear hits over clear hits and misses: the figure that bears on `decide`. */
    agreement_when_clear: z.number().nullable(),
  })
  .meta({ id: "CheckTally" });
export type CheckTally = z.output<typeof CheckTally>;

const CheckAccuracy = z.object({
  check_id: z.string(),
  /** In the newest version that carries the Check. */
  check_name: z.string(),
  attached_to: z.enum(checkRunAttachments),
  /** In the current version; null when it no longer carries the Check. */
  setting: z.enum(checkSettings).nullable(),
  /** For a `decide` Check still sampled at the proving rate under the model in force, the engine's sentence; else null. */
  proving: z.string().nullable(),
  figures: CheckTally,
  /** In version order. */
  by_version: z.array(
    z.object({ process_version_id: z.string(), version_number: z.int(), figures: CheckTally }),
  ),
  /** By adapter, model name, and model version, by code unit. */
  by_model: z.array(
    z.object({
      adapter: z.string(),
      model_name: z.string().nullable(),
      model_version: z.string().nullable(),
      figures: CheckTally,
    }),
  ),
});

export const getCheckAccuracy = contract({
  name: "get-check-accuracy",
  group: "checks",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}/check-accuracy",
  input: z.strictObject({
    project_id: rowId,
    process_id: rowId,
    check_id: z.string().min(1).optional(),
    as_of: optionalInstant,
  }),
  output: z.object({
    process_id: z.string(),
    process_name: z.string(),
    as_of: z.string(),
    totals: CheckTally,
    /** Each Check that ran on a case, by id, by code unit. */
    checks: z.array(CheckAccuracy),
  }),
  permissions: ["project.read"],
  description:
    "How often reviewers agreed with each check of a process, from the cases the caller can see, overall, per process version, and per model, as of a time.",
});

export const checkContracts = [
  runChecks,
  listCheckRuns,
  getCheckRun,
  suggestReturnAsks,
  getCheckAccuracy,
];
