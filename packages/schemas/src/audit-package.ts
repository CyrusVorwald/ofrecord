import { z } from "zod";
import { actorKinds } from "./actors.ts";
import { QueryFilter } from "./case-query.ts";
import { AssignmentRow, DecisionRow, EvidenceRow } from "./contracts/cases.ts";
import { CheckRunView } from "./contracts/checks.ts";
import {
  EvidenceStatus,
  MilestoneEvaluation,
  RequirementEvaluation,
  StageEvaluation,
} from "./evaluation.ts";
import { Channel, HistoryEntryPublic } from "./history.ts";
import { answeredDay, answeredInstant } from "./inputs.ts";
import {
  attributeOwnerKinds,
  attributeTypeNames,
  finalStates,
  noticeChannels,
  openChannels,
  outcomeEffects,
} from "./lists.ts";
import { attendeeKinds, consentEventKinds, meetingSources } from "./meetings.ts";
import { StoredProcessDefinition } from "./process-definition.ts";
import { legalHoldKinds, retentionClasses } from "./records.ts";
import { ReturnedAsks, StoredReturnAsk } from "./return-asks.ts";
import { VerificationReport } from "./verification.ts";

/**
 * The Audit package's `package.json` and `manifest.json` (docs/audit-package.md). The bundle is
 * self-contained: its record shapes carry the fields of the public API rows (./contracts). Decisions,
 * Evidence, and Assignments derive from those rows; for the other kinds a drift test in the service
 * proves each public row schema parses the matching bundle item. A Decision's
 * `superseded_by_history_id` is null when a command after `as_of` superseded it. Every id has a name
 * beside it or resolves to one elsewhere in the same bundle.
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
}).extend({
  outcomes: z.array(z.object({ name: z.string(), effect: z.enum(outcomeEffects) })),
  evidence: EvidenceStatus.omit({ accepts: true }),
  /** The explanation with the deadline's sentence after it, as the package prints it. */
  explanation: z.string(),
  case_requirement_id: z.string().nullable(),
});
export type AuditRequirement = z.infer<typeof AuditRequirement>;

/**
 * The package names each cited Policy version once, in `policy_versions`, and prints each Decision's
 * sentence in its timeline.
 */
export const AuditDecision = DecisionRow.omit({ sentence: true, policy_versions: true })
  .extend({
    sequence: z.int(),
    superseded_by_sequence: z.int().nullable(),
    /** Whether it came by its deadline; null when there was none. */
    deadline_met: z.boolean().nullable(),
    /** The runs behind a Decision made by a Check (A); empty when none. */
    check_run_ids: z.array(z.string()),
    /** A Return's asks (A); empty when it carries none. */
    asks: z.array(StoredReturnAsk),
    /** The Requirements of the Condition it created (2), the owner's first; empty when none. */
    condition_requirement_ids: z.array(z.string()),
    /**
     * Reserved for the high-assurance mode (designed, not built; docs/security.md): when the person
     * signed in again to decide, and the meaning the signature carries. Absent unless set.
     */
    reauthenticated_at: answeredInstant.optional(),
    signature_meaning: z.string().optional(),
  })
  .strict();

/**
 * A run on the case (A), as `get-check-run` answers it, with the first entry by `as_of` that names
 * it. The package keeps its own flat model columns, as its CSV does: the name and version of the
 * model `adapter` called, each null when none was called.
 */
const AuditCheckRun = CheckRunView.omit({ model: true }).extend({
  model_name: z.string().nullable(),
  model_version: z.string().nullable(),
  sequence: z.int().nullable(),
});
export type AuditDecision = z.infer<typeof AuditDecision>;

const AuditDocument = z.strictObject({
  id: z.string(),
  name: z.string(),
  document_type_slug: z.string(),
  document_type_name: z.string(),
  version: z.strictObject({ id: z.string(), version_number: z.int() }),
  file: z.strictObject({
    id: z.string(),
    sha256: z.string(),
    size_bytes: z.number(),
    content_type: z.string(),
    original_name: z.string(),
  }),
  /**
   * Whether the Version's bytes are in the package, at `bytes_path` (docs/audit-package.md, Files).
   * `bytes_left_out` says why not: the request asked for none.
   */
  bytes_included: z.boolean(),
  bytes_path: z.string().nullable(),
  bytes_left_out: z.enum(["not_asked"]).nullable(),
});

export const AuditEvidence = EvidenceRow.extend({
  sequence: z.int(),
  requirement_name: z.string().nullable(),
  document: AuditDocument.nullable(),
}).strict();
export type AuditEvidence = z.infer<typeof AuditEvidence>;

const AuditFormResponse = z.strictObject({
  id: z.string(),
  project_id: z.string(),
  form_version_id: z.string(),
  values: z.record(z.string(), z.unknown()),
  submitted_by_actor_id: z.string(),
  channel: Channel,
  submitted_at: answeredInstant,
  created_at: answeredInstant,
  form: IdName,
  form_version: z.strictObject({ id: z.string(), version_number: z.int() }),
  /** Each field's label and its value as shown, in the Form version's field order. */
  fields: z.array(z.strictObject({ slug: z.string(), label: z.string(), value_text: z.string() })),
});

const AuditAttribute = z.strictObject({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  type: z.enum(attributeTypeNames),
  owner_kind: z.enum(attributeOwnerKinds),
});

const AuditAttributeValue = z.strictObject({
  id: z.string(),
  attribute_id: z.string(),
  attribute: z.string(),
  value: z.unknown(),
  ordinal: z.int(),
  active_from: answeredInstant,
  /** Null when the value was still active at `as_of`. */
  active_until: answeredInstant.nullable(),
  channel: Channel,
  history_id: z.string().nullable(),
  created_by_actor_id: z.string(),
  /** Set when the value was held by the Case rather than its Record. */
  case_id: z.string().nullable(),
  attribute_name: z.string(),
  value_text: z.string(),
  history_sequence: z.int().nullable(),
});

/** The package names a Case, a Requirement, and a Role once, elsewhere, so not beside each Assignment. */
const AuditAssignment = AssignmentRow.omit({
  project_id: true,
  case_number: true,
  case_title: true,
  requirement_name: true,
  requirement_kind: true,
  assignee_role: true,
  overdue: true,
}).strict();

const AuditComment = z.strictObject({
  id: z.string(),
  project_id: z.string().nullable(),
  case_id: z.string().nullable(),
  record_id: z.string().nullable(),
  parent_comment_id: z.string().nullable(),
  /** Markdown; null when it was deleted at or before `as_of`. */
  body: z.string().nullable(),
  author_actor_id: z.string(),
  channel: Channel,
  deleted_at: answeredInstant.nullable(),
  deleted_by_actor_id: z.string().nullable(),
  created_at: answeredInstant,
  /** When its body last changed by `as_of`; null when it never had. */
  edited_at: answeredInstant.nullable(),
  /** Its earlier bodies, oldest first, beside `edited_at`; empty when it was never edited. */
  versions: z.array(z.strictObject({ body: z.string(), created_at: answeredInstant })),
  /**
   * Each resolve and reopen of its thread by `as_of`, in order, who and when, on a thread's first
   * comment (wave 7, CMP-6); empty when there was none.
   */
  resolutions: z.array(
    z.strictObject({ resolved: z.boolean(), at: answeredInstant, by_actor_id: z.string() }),
  ),
});

const AuditMigration = z.strictObject({
  history_id: z.string(),
  sequence: z.int(),
  occurred_at: answeredInstant,
  actor_id: z.string(),
  from_process_version_id: z.string(),
  to_process_version_id: z.string(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  migrated: z.array(z.string()),
  not_re_added: z.array(z.string()),
  sentences: z.array(z.string()),
});

/** A `reopen-case` by `as_of` (2), with the end it undid (docs/audit-package.md, Summary). */
const AuditReopening = z.strictObject({
  sequence: z.int(),
  occurred_at: answeredInstant,
  actor_id: z.string(),
  reason: z.string(),
  ended_at: answeredInstant,
  final_state: z.enum(finalStates),
});

/**
 * A person's first open of an Assignment or of a cited Version by `as_of` (docs/audit-package.md,
 * Certificate): exactly one of `assignment_id` and `document_version_id` is set.
 */
const AuditOpen = z.strictObject({
  id: z.string(),
  actor_id: z.string(),
  assignment_id: z.string().nullable(),
  document_version_id: z.string().nullable(),
  channel: z.enum(openChannels),
  opened_at: answeredInstant,
});
export type AuditOpen = z.infer<typeof AuditOpen>;

/**
 * When an Assignment's notice went out by `as_of`, and how (docs/audit-package.md, Certificate):
 * the narrow read of a notice, never its recipient or content.
 */
const AuditNotice = z.strictObject({
  assignment_id: z.string(),
  channel: z.enum(noticeChannels),
  sent_at: answeredInstant,
});
export type AuditNotice = z.infer<typeof AuditNotice>;

const AuditIntegrity = z.strictObject({
  first_sequence: z.int().nullable(),
  last_sequence: z.int().nullable(),
  /** True when the history holds every sequence number from 1 to the last. */
  contiguous: z.boolean(),
  missing_sequences: z.array(z.int()),
});

/**
 * A Meeting about the Case (wave 6; docs/audit-package.md, Meetings and pages): its time, title,
 * and source, who attended, and each layer of notice and consent in order with the rules that
 * asked. Never its transcript, notes, or chat.
 */
const AuditMeeting = z.strictObject({
  id: z.string(),
  title: z.string(),
  starts_at: answeredInstant,
  ends_at: answeredInstant.nullable(),
  source: z.enum(meetingSources),
  attendees: z.array(
    z.strictObject({
      id: z.string(),
      actor_id: z.string().nullable(),
      name: z.string(),
      kind: z.enum(attendeeKinds),
    }),
  ),
  consent_events: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(consentEventKinds),
      attendee_id: z.string().nullable(),
      actor_id: z.string(),
      rule_ids: z.array(z.strictObject({ id: z.string(), version: z.int() })),
      segment_id: z.string().nullable(),
      occurred_at: answeredInstant,
    }),
  ),
});
export type AuditMeeting = z.infer<typeof AuditMeeting>;

/**
 * How a legal hold reaches a Case's material (owner decision 3, 2026-10-31): it names the Case or
 * one of its Meetings, names another Case that shares one of its Meetings (`shared_meeting`; PR 2's
 * diff review, N4) or one of its context items (`shared_context`; PR 2's diff review, M1; the
 * owner's delegate, 2026-11-07), holds the whole Organization, holds by words alone (matching words
 * anywhere in the Organization), or holds a person who took part in the Case.
 */
const legalHoldApplies = [
  "case",
  "meeting",
  "shared_meeting",
  "shared_context",
  "organization",
  "words",
  "custodian",
] as const;

/**
 * A legal hold placed by the instant that may reach the Case's material (wave 6, slice F; ADR
 * 0018, section 8): who placed it and when, its release once released by then, and how it applies.
 */
const AuditLegalHold = z.strictObject({
  id: z.string(),
  name: z.string(),
  kind: z.enum(legalHoldKinds),
  reason: z.string(),
  placed_at: answeredInstant,
  placed_by_actor_id: z.string(),
  released_at: answeredInstant.nullable(),
  released_by_actor_id: z.string().nullable(),
  applies: z.enum(legalHoldApplies),
});
export type AuditLegalHold = z.infer<typeof AuditLegalHold>;

/** A Meeting's transcript the disposal job removed by the instant: each segment's id and SHA-256. */
const AuditDisposal = z.strictObject({
  id: z.string(),
  meeting_id: z.string(),
  retention_class: z.enum(retentionClasses),
  citation: z.string(),
  count: z.int(),
  subject_ids: z.array(z.string()),
  hashes: z.array(z.string()),
  ran_at: answeredInstant,
});
export type AuditDisposal = z.infer<typeof AuditDisposal>;

export const AuditCase = z.strictObject({
  id: z.string(),
  number: z.int(),
  display_name: z.string(),
  record: z.strictObject({ id: z.string(), object: IdName, display_name: z.string() }),
  process: IdName,
  process_version_id: z.string(),
  started_at: answeredInstant,
  started_by_actor_id: z.string(),
  ended_at: answeredInstant.nullable(),
  final_state: z.enum(finalStates).nullable(),
  requirements_as_of: z.array(AuditRequirement),
  milestones_as_of: z.array(MilestoneEvaluation),
  stages_as_of: z.array(StageEvaluation),
  // The bundle names each client once, in `clients`.
  history: z.array(HistoryEntryPublic.omit({ sentence: true, client_name: true })),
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
  /** First opens by `as_of`, by `opened_at`, then id: what the certificate prints as Opened. */
  opens: z.array(AuditOpen),
  /** Each Assignment's notices sent by `as_of`, by `sent_at`, then Assignment and channel. */
  notices: z.array(AuditNotice),
  integrity: AuditIntegrity,
  /** Each reopening by `as_of` (2), oldest first; empty when it has none. */
  reopenings: z.array(AuditReopening),
  /** Its runs by `as_of` (A), oldest first; empty when it has none. */
  check_runs: z.array(AuditCheckRun),
  /** Where the asks of each Return still in force stand, by reopened Requirement (A); empty when none carries asks. */
  returned_asks: z.record(z.string(), ReturnedAsks),
  /** Its Meetings by `as_of` (wave 6), by start; empty when it has none. */
  meetings: z.array(AuditMeeting),
  /** The holds that may reach its material by `as_of` (wave 6), oldest first; empty when none. */
  legal_holds: z.array(AuditLegalHold),
  /** Its Meetings' transcripts removed by `as_of` (wave 6), oldest first; empty when none. */
  disposals: z.array(AuditDisposal),
});
export type AuditCase = z.infer<typeof AuditCase>;

const AuditActor = z.strictObject({
  id: z.string(),
  display_name: z.string(),
  kind: z.enum(actorKinds),
  /** The names this Actor's Decisions recorded, when they differ from today's. */
  display_name_snapshots: z.array(z.string()),
  organization: IdName,
  /** Role names held at `as_of`, sorted. */
  roles_as_of: z.array(z.string()),
  /** A Member's or an External Participant's address now, as the certificate prints it; null for any other kind. */
  email: z.string().nullable(),
  /** An External Participant's Party, its Record and display name now (2). */
  party: IdName.optional(),
});

const AuditPolicyVersion = z.strictObject({
  id: z.string(),
  policy_id: z.string(),
  version_number: z.int(),
  text: z.string(),
  effective_from: answeredDay,
  effective_until: answeredDay.nullable(),
  source_url: z.string().nullable(),
  saved_by_actor_id: z.string(),
  created_at: answeredInstant,
  policy: z.strictObject({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    citation: z.string().nullable(),
  }),
});

const AuditProcessVersion = z.strictObject({
  id: z.string(),
  process_id: z.string(),
  version_number: z.int(),
  definition: StoredProcessDefinition,
  definition_schema_version: z.int(),
  verification_report: VerificationReport,
  source: z.record(z.string(), z.unknown()).nullable(),
  saved_by_actor_id: z.string(),
  created_at: answeredInstant,
  process: IdName,
});

/**
 * A flat term of the `list-cases` filter a package of several Cases was asked for by (2), or its
 * search: the field as `list-cases` takes it, its value resolved, and the value as the case list
 * names it. The filter tree is the package's `filter.tree`.
 */
export const AuditFilterTerm = z.strictObject({
  field: z.string(),
  value: z.union([z.string(), z.boolean()]),
  text: z.string(),
});
export type AuditFilterTerm = z.infer<typeof AuditFilterTerm>;

/**
 * The `list-cases` filter tree a package was asked for by (quality B-10): the tree as stored, its
 * Attributes named by id and a "me" as typed; who "me" was when the package was asked for, the
 * requester, when the tree names "me" or Following, else null; and the case list's sentence for
 * it, which names that person where the tree says "me".
 */
export const AuditFilterTree = z.strictObject({
  filter: QueryFilter,
  me: IdName.nullable(),
  text: z.string(),
});
export type AuditFilterTree = z.infer<typeof AuditFilterTree>;

export const AuditBundle = z.strictObject({
  schema_version: z.literal(AUDIT_BUNDLE_SCHEMA_VERSION),
  as_of: answeredInstant,
  organization: IdName,
  project: IdName,
  /**
   * The Cases in the package's order, which is id order, and the filter that chose them, if one
   * did: the rest is null for Cases named by id.
   */
  filter: z.strictObject({
    case_ids: z.array(z.string()).min(1),
    /** The filter's flat terms and its search, in `list-cases`' order; empty for a tree alone. */
    list_cases: z.array(AuditFilterTerm).nullable(),
    /** The filter's tree; null when it gave none. */
    tree: AuditFilterTree.nullable(),
    /**
     * When the filter chose the Cases: the instant the package was asked for, at which its
     * conditions, relative dates among them, were judged (wave 6).
     */
    chosen_at: answeredInstant.nullable(),
  }),
  cases: z.array(AuditCase),
  actors: z.array(AuditActor),
  /**
   * Each connected client a channel in the bundle came through (`mcp:<client>`), by the name the
   * Organization's list gives it now, revoked or not; a channel no client holds is absent, and the
   * package says its slug in words. By channel.
   */
  clients: z.array(z.strictObject({ channel: Channel, name: z.string() })),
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
    as_of: answeredInstant,
    formats: z.array(z.enum(auditPackageFormats)),
    include_file_content: z.boolean(),
  }),
  as_of: answeredInstant,
  generated_at: answeredInstant,
  generated_by: z.strictObject({ actor_id: z.string(), display_name: z.string() }),
  /** SHA-256 of `package.json`. */
  package_hash: z.string(),
  /** Every other file in the ZIP with its SHA-256 and size, in ZIP order. */
  files: z.array(z.strictObject({ path: z.string(), sha256: z.string(), size_bytes: z.int() })),
  /**
   * The seal: `manifest.sig` is the key's ECDSA signature of `manifest.json`'s bytes, and
   * `signing-key.pem` its public key, whose SHA-256 (of the DER) is `key_id`, as the deployment
   * publishes it at `keys_at` (docs/audit-package.md, The seal). Null for a package not sealed.
   */
  signing: z
    .strictObject({
      key_id: z.string(),
      algorithm: z.literal("ES256"),
      public_key: z.literal("signing-key.pem"),
      signature: z.literal("manifest.sig"),
      keys_at: z.string().nullable(),
      /**
       * The trusted timestamp of the package hash (RFC 3161), from the authority the profile
       * names: its host, the time it states, and `package.tsr`, its whole response; null where the
       * profile names none.
       */
      timestamp: z
        .strictObject({
          authority: z.string(),
          at: answeredInstant,
          response: z.literal("package.tsr"),
        })
        .nullable(),
    })
    .nullable(),
});
export type AuditManifest = z.infer<typeof AuditManifest>;

/**
 * What OfRecord's own record says of a package hash, as `/verify` answers it in JSON to anyone
 * holding the package (docs/security.md, Verifying a package): outside `/api`, so outside the
 * OpenAPI document; this schema is its contract, committed as JSON Schema in
 * apps/api/verify.schema.json with `PublishedKey`'s (quality api B-11).
 */
export const PackageVerification = z.discriminatedUnion("matches", [
  z.strictObject({ matches: z.literal(false) }),
  z.strictObject({
    matches: z.literal(true),
    /** The numbers of the Cases the package holds, lowest first. */
    case_numbers: z.array(z.int()),
    /** Each time OfRecord generated a package with this hash, earliest first. */
    generated_at: z.array(z.string()),
    /** The key that sealed each of those, in the same order; null for one not sealed. */
    signing_key_ids: z.array(z.string().nullable()),
    /**
     * The trusted timestamp of each, in the same order: when the authority says it existed, and
     * the authority; null for one the deployment's profile gave no authority for.
     */
    timestamps: z.array(z.strictObject({ at: answeredInstant, authority: z.string() }).nullable()),
  }),
]);
export type PackageVerification = z.infer<typeof PackageVerification>;

/** One key as the deployment publishes it at `/verify/keys` (docs/security.md, Signing keys). */
export const PublishedKey = z.strictObject({
  id: z.string(),
  algorithm: z.literal("ES256"),
  public_key_pem: z.string(),
  certificate_pem: z.string(),
  active_from: answeredInstant,
  /** Null for the key in use; a retired key still checks what it sealed before. */
  retired_at: answeredInstant.nullable(),
});
export type PublishedKey = z.infer<typeof PublishedKey>;
