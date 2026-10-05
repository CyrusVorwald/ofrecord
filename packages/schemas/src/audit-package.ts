import { z } from "zod";
import { actorKinds } from "./actors.ts";
import { evidenceKinds } from "./commands.ts";
import { assignmentStatuses } from "./contracts/cases.ts";
import { attributeOwnerKinds } from "./contracts/data.ts";
import {
  EvidenceStatus,
  finalStates,
  MilestoneEvaluation,
  RequirementEvaluation,
  StageEvaluation,
} from "./evaluation.ts";
import { HistoryEntryPublic } from "./history.ts";
import { ProcessDefinition } from "./process-definition.ts";
import { VerificationReport } from "./verification.ts";

/**
 * The Audit package's `package.json` and `manifest.json` (docs/audit-package.md). The bundle is
 * self-contained: its record shapes carry the fields of the public API rows (`get-case-history`,
 * `get-evidence`, `get-record-history`, and the rest), which live in the service; a drift test there
 * proves each public row schema parses the matching bundle item. Every id has a name beside it or
 * resolves to one elsewhere in the same bundle.
 */
export const auditPackageFormats = ["pdf", "json", "csv"] as const;
export type AuditPackageFormat = (typeof auditPackageFormats)[number];
export const auditPackageStatuses = ["queued", "ready", "failed"] as const;
export const AUDIT_BUNDLE_SCHEMA_VERSION = 1;

const IdName = z.strictObject({ id: z.string(), name: z.string() });

/**
 * A Requirement at `as_of` as the engine evaluated it, without what today's grants decide or what
 * a page for a reader adds, such as the document types a file may still be added as.
 */
export const AuditRequirement = RequirementEvaluation.omit({
  eligible: true,
  barred: true,
  waitingOn: true,
  stageId: true,
  whyYouMayAct: true,
  dueSentence: true,
  reasonHelp: true,
  outcomes: true,
}).extend({
  outcomes: z.array(z.object({ name: z.string(), effect: z.string() })),
  evidence: EvidenceStatus.omit({ accepts: true }),
  /** The explanation with the deadline's sentence after it, as the package prints it. */
  explanation: z.string(),
  case_requirement_id: z.string().nullable(),
});
export type AuditRequirement = z.infer<typeof AuditRequirement>;

export const AuditDecision = z.strictObject({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string(),
  requirement_id: z.string(),
  history_id: z.string(),
  requirement_name_snapshot: z.string(),
  outcome: z.string(),
  effect: z.string(),
  actor_id: z.string(),
  actor_display_name_snapshot: z.string(),
  authority: z.string(),
  on_behalf_of_actor_id: z.string().nullable(),
  channel: z.string(),
  rationale: z.string().nullable(),
  evidence_ids: z.array(z.string()),
  policy_version_ids: z.array(z.string()),
  due_at_snapshot: z.string().nullable(),
  /** Null when a command after `as_of` superseded it. */
  superseded_by_history_id: z.string().nullable(),
  reconfirms_decision_id: z.string().nullable(),
  occurred_at: z.string(),
  sequence: z.number().int(),
  superseded_by_sequence: z.number().int().nullable(),
  /** Whether it came by its deadline; null when there was none. */
  deadline_met: z.boolean().nullable(),
});
export type AuditDecision = z.infer<typeof AuditDecision>;

export const AuditDocument = z.strictObject({
  id: z.string(),
  name: z.string(),
  document_type_slug: z.string(),
  document_type_name: z.string(),
  version: z.strictObject({ id: z.string(), version_number: z.number().int() }),
  file: z.strictObject({
    id: z.string(),
    sha256: z.string(),
    size_bytes: z.number(),
    content_type: z.string(),
    original_name: z.string(),
  }),
  /** Phase 1 packages reference files by hash and name; the bytes are not included. */
  bytes_included: z.literal(false),
});

export const AuditEvidence = z.strictObject({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string().nullable(),
  requirement_id: z.string().nullable(),
  kind: z.enum(evidenceKinds),
  document_version_id: z.string().nullable(),
  form_response_id: z.string().nullable(),
  role: z.string().nullable(),
  supersedes_evidence_id: z.string().nullable(),
  channel: z.string(),
  history_id: z.string(),
  created_at: z.string(),
  created_by_actor_id: z.string(),
  sequence: z.number().int(),
  requirement_name: z.string().nullable(),
  document: AuditDocument.nullable(),
});
export type AuditEvidence = z.infer<typeof AuditEvidence>;

export const AuditFormResponse = z.strictObject({
  id: z.string(),
  project_id: z.string(),
  form_version_id: z.string(),
  values: z.record(z.string(), z.unknown()),
  submitted_by_actor_id: z.string(),
  channel: z.string(),
  submitted_at: z.string(),
  created_at: z.string(),
  form: IdName,
  form_version: z.strictObject({ id: z.string(), version_number: z.number().int() }),
  /** Each field's label and its value as shown, in the Form version's field order. */
  fields: z.array(z.strictObject({ slug: z.string(), label: z.string(), value_text: z.string() })),
});

export const AuditAttribute = z.strictObject({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  type: z.string(),
  owner_kind: z.enum(attributeOwnerKinds),
});

export const AuditAttributeValue = z.strictObject({
  id: z.string(),
  attribute_id: z.string(),
  attribute: z.string(),
  value: z.unknown(),
  ordinal: z.number().int(),
  active_from: z.string(),
  /** Null when the value was still active at `as_of`. */
  active_until: z.string().nullable(),
  channel: z.string(),
  history_id: z.string().nullable(),
  created_by_actor_id: z.string(),
  /** Set when the value was held by the Case rather than its Record. */
  case_id: z.string().nullable(),
  attribute_name: z.string(),
  value_text: z.string(),
  history_sequence: z.number().int().nullable(),
});
export type AuditAttributeValue = z.infer<typeof AuditAttributeValue>;

export const AuditAssignment = z.strictObject({
  id: z.string(),
  case_id: z.string(),
  case_requirement_id: z.string(),
  requirement_id: z.string(),
  assignee_actor_id: z.string().nullable(),
  due_at: z.string().nullable(),
  status: z.enum(assignmentStatuses),
  completed_by_history_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const AuditComment = z.strictObject({
  id: z.string(),
  project_id: z.string().nullable(),
  case_id: z.string().nullable(),
  record_id: z.string().nullable(),
  parent_comment_id: z.string().nullable(),
  /** Markdown; null when it was deleted at or before `as_of`. */
  body: z.string().nullable(),
  author_actor_id: z.string(),
  channel: z.string(),
  deleted_at: z.string().nullable(),
  deleted_by_actor_id: z.string().nullable(),
  created_at: z.string(),
  /** When its body last changed by `as_of`; absent when it never had, so such a package keeps its bytes. */
  edited_at: z.string().optional(),
  /** Its earlier bodies, oldest first, beside `edited_at`. */
  versions: z.array(z.strictObject({ body: z.string(), created_at: z.string() })).optional(),
});

export const AuditMigration = z.strictObject({
  history_id: z.string(),
  sequence: z.number().int(),
  occurred_at: z.string(),
  actor_id: z.string(),
  from_process_version_id: z.string(),
  to_process_version_id: z.string(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  migrated: z.array(z.string()),
  not_re_added: z.array(z.string()),
  sentences: z.array(z.string()),
});

export const AuditIntegrity = z.strictObject({
  first_sequence: z.number().int().nullable(),
  last_sequence: z.number().int().nullable(),
  /** True when the history holds every sequence number from 1 to the last. */
  contiguous: z.boolean(),
  missing_sequences: z.array(z.number().int()),
});

export const AuditCase = z.strictObject({
  id: z.string(),
  number: z.number().int(),
  display_name: z.string(),
  record: z.strictObject({ id: z.string(), object: IdName, display_name: z.string() }),
  process: IdName,
  process_version_id: z.string(),
  started_at: z.string(),
  started_by_actor_id: z.string(),
  ended_at: z.string().nullable(),
  final_state: z.enum(finalStates).nullable(),
  requirements_as_of: z.array(AuditRequirement),
  milestones_as_of: z.array(MilestoneEvaluation),
  stages_as_of: z.array(StageEvaluation),
  history: z.array(HistoryEntryPublic.omit({ sentence: true })),
  decisions: z.array(AuditDecision),
  evidence: z.array(AuditEvidence),
  form_responses: z.array(AuditFormResponse),
  attributes: z.array(AuditAttribute),
  attribute_history: z.array(AuditAttributeValue),
  assignments: z.array(AuditAssignment),
  comments: z.array(AuditComment),
  /** Shares arrive in Phase 2; a Phase 1 package holds none. */
  shares: z.array(z.never()),
  migrations: z.array(AuditMigration),
  integrity: AuditIntegrity,
});
export type AuditCase = z.infer<typeof AuditCase>;

export const AuditActor = z.strictObject({
  id: z.string(),
  display_name: z.string(),
  kind: z.enum(actorKinds),
  /** The names this Actor's Decisions recorded, when they differ from today's. */
  display_name_snapshots: z.array(z.string()),
  organization: IdName,
  /** Role names held at `as_of`, sorted. */
  roles_as_of: z.array(z.string()),
});
export type AuditActor = z.infer<typeof AuditActor>;

export const AuditPolicyVersion = z.strictObject({
  id: z.string(),
  policy_id: z.string(),
  version_number: z.number().int(),
  text: z.string(),
  effective_from: z.string(),
  effective_until: z.string().nullable(),
  source_url: z.string().nullable(),
  saved_by_actor_id: z.string(),
  created_at: z.string(),
  policy: z.strictObject({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    citation: z.string().nullable(),
  }),
});
export type AuditPolicyVersion = z.infer<typeof AuditPolicyVersion>;

export const AuditProcessVersion = z.strictObject({
  id: z.string(),
  process_id: z.string(),
  version_number: z.number().int(),
  definition: ProcessDefinition,
  definition_schema_version: z.number().int(),
  verification_report: VerificationReport,
  source: z.record(z.string(), z.unknown()).nullable(),
  saved_by_actor_id: z.string(),
  created_at: z.string(),
  process: IdName,
});
export type AuditProcessVersion = z.infer<typeof AuditProcessVersion>;

export const AuditBundle = z.strictObject({
  schema_version: z.literal(AUDIT_BUNDLE_SCHEMA_VERSION),
  as_of: z.string(),
  organization: IdName,
  project: IdName,
  filter: z.strictObject({ case_ids: z.tuple([z.string()]) }),
  cases: z.array(AuditCase),
  actors: z.array(AuditActor),
  policy_versions: z.array(AuditPolicyVersion),
  process_versions: z.array(AuditProcessVersion),
});
export type AuditBundle = z.infer<typeof AuditBundle>;

/** `manifest.json`: the only place generation metadata lives (docs/audit-package.md, ZIP). */
export const AuditManifest = z.strictObject({
  schema_version: z.literal(AUDIT_BUNDLE_SCHEMA_VERSION),
  generator_version: z.string(),
  inputs: z.strictObject({
    case_ids: z.array(z.string()),
    as_of: z.string(),
    formats: z.array(z.enum(auditPackageFormats)),
    include_file_content: z.literal(false),
  }),
  as_of: z.string(),
  generated_at: z.string(),
  generated_by: z.strictObject({ actor_id: z.string(), display_name: z.string() }),
  /** SHA-256 of `package.json`. */
  package_hash: z.string(),
  /** Every other file in the ZIP with its SHA-256 and size, in ZIP order. */
  files: z.array(
    z.strictObject({ path: z.string(), sha256: z.string(), size_bytes: z.number().int() }),
  ),
});
export type AuditManifest = z.infer<typeof AuditManifest>;
