import { z } from "zod";
import { authorityEnum, identificationMethodEnum } from "../actors.ts";
import {
  attributeKey,
  CountCoverage,
  caseOrderAndGroups,
  filterFor,
  QueryCoverage,
} from "../case-query.ts";
import { evidenceKinds } from "../commands.ts";
import { Evaluation } from "../evaluation.ts";
import { Channel, HistoryEntryPublic } from "../history.ts";
import {
  actorOrMe,
  answeredDay,
  answeredInstant,
  definitionRef,
  optionalInstant,
  queryBoolean,
  rowId,
  searchQuery,
  slug,
} from "../inputs.ts";
import {
  accessCodeStates,
  assignmentStatuses,
  caseStates,
  checkRunResults,
  finalStates,
  outcomeEffects,
  requirementKinds,
  requirementStatuses,
  signInFactors,
  typeSources,
} from "../lists.ts";
import { countedPage, limitUpTo, page, pageInput } from "../pagination.ts";
import { checkSettings } from "../process-definition.ts";
import { ATTRIBUTE_FIELD, countableFields } from "../query.ts";
import { contract } from "../registry.ts";
import { ReturnedAsks } from "../return-asks.ts";
import { SLUG_LENGTH_MAX } from "../slug.ts";
import { versionStatuses } from "./documents.ts";

/** Row shapes on the wire (docs/client-architecture.md: per-table rows; every Case carries `version`). */
export const CaseRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    process_id: z.string(),
    process_version_id: z.string(),
    record_id: z.string(),
    intake_form_response_id: z.string().nullable(),
    number: z.int(),
    version: z.int(),
    final_state: z.enum(finalStates).nullable(),
    started_at: answeredInstant,
    ended_at: answeredInstant.nullable(),
    created_at: answeredInstant,
    updated_at: answeredInstant,
    created_by_actor_id: z.string(),
    /**
     * Who started it: the Member an App filed it for, else who created it, the one starter every
     * read names and `started_by` filters by.
     */
    started_by_actor_id: z.string(),
    /** The request in the system that sent it, and the App that sent it, or null (ADR 0014, section 3). */
    external_ref: z
      .object({
        source: z.string(),
        id: z.string(),
        url: z.string().nullable(),
        app: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: "CaseRow" });
export type CaseRow = z.infer<typeof CaseRow>;

/**
 * An Assignment with the names a list shows beside its ids: the Case's number and title, the
 * Requirement's name and kind, and whether its deadline has passed. A pool Assignment names the
 * Role it waits on; one that names an Actor names no Role.
 */
export const AssignmentRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    case_id: z.string(),
    case_number: z.int(),
    case_title: z.string(),
    case_requirement_id: z.string(),
    requirement_id: z.string(),
    requirement_name: z.string(),
    requirement_kind: z.enum(requirementKinds),
    assignee_actor_id: z.string().nullable(),
    assignee_role: z.string().nullable(),
    due_at: answeredInstant.nullable(),
    overdue: z.boolean(),
    status: z.enum(assignmentStatuses),
    completed_by_history_id: z.string().nullable(),
    created_at: answeredInstant,
    updated_at: answeredInstant,
    /** Reminders sent while it waited, and the most it may be sent (docs/process-definition.md, Reminders). */
    reminders_sent: z.int(),
    reminders_max: z.int(),
  })
  .meta({ id: "AssignmentRow" });
export type AssignmentRow = z.infer<typeof AssignmentRow>;

/** A Policy version a Decision cited, named as the Case page shows it. */
const CitedPolicyVersion = z
  .object({
    policy_version_id: z.string(),
    policy_id: z.string(),
    policy_name: z.string(),
    citation: z.string().nullable(),
    version_number: z.int(),
    /** The day it took effect, `YYYY-MM-DD`. */
    effective_from: answeredDay,
    /** The version as the Audit package cites it: "Delegation of authority, schedule A, version 1". */
    text: z.string(),
  })
  .meta({ id: "CitedPolicyVersion" });

export const DecisionRow = z
  .object({
    id: z.string(),
    case_id: z.string(),
    case_requirement_id: z.string(),
    requirement_id: z.string(),
    history_id: z.string(),
    requirement_name_snapshot: z.string(),
    outcome: z.string(),
    effect: z.enum(outcomeEffects),
    actor_id: z.string(),
    actor_display_name_snapshot: z.string(),
    authority: authorityEnum,
    on_behalf_of_actor_id: z.string().nullable(),
    channel: Channel,
    /** The decision as the engine says it to the reader: "You chose Approve on 27 September 2026." */
    sentence: z.string(),
    rationale: z.string().nullable(),
    evidence_ids: z.array(z.string()),
    policy_version_ids: z.array(z.string()),
    /** The versions `policy_version_ids` names, in that order. */
    policy_versions: z.array(CitedPolicyVersion),
    due_at_snapshot: z.string().nullable(),
    superseded_by_history_id: z.string().nullable(),
    reconfirms_decision_id: z.string().nullable(),
    occurred_at: answeredInstant,
    /** How the person who recorded it was identified (docs/security.md, Identification at decision). */
    identification_method: identificationMethodEnum,
    /** The sign-in issuer the method rests on, for `signed_in`, `email_link_signed_in`, and `chat_same_tenant`; else null. */
    identity_provider: z.string().nullable(),
    /**
     * The sign-in the method rests on, as the identity provider said (docs/security.md,
     * Identification at decision): its `amr` methods, its `acr` class, when the person signed in,
     * and `multi` or `single` factor, null when the provider said neither. Null for a method that
     * rests on no sign-in.
     */
    sign_in_methods: z.array(z.string()).nullable(),
    sign_in_context_class: z.string().nullable(),
    signed_in_at: answeredInstant.nullable(),
    sign_in_factors: z.enum(signInFactors).nullable(),
    /** Reserved for the high-assurance mode (designed, not built): when the person signed in again to decide. Null today. */
    reauthenticated_at: answeredInstant.nullable(),
    /** Reserved for the high-assurance mode: the meaning the signature carries, as printed. Null today. */
    signature_meaning: z.string().nullable(),
  })
  .meta({ id: "DecisionRow" });

export const EvidenceRow = z
  .object({
    id: z.string(),
    case_id: z.string(),
    case_requirement_id: z.string().nullable(),
    requirement_id: z.string().nullable(),
    kind: z.enum(evidenceKinds),
    document_version_id: z.string().nullable(),
    form_response_id: z.string().nullable(),
    role: z.string().nullable(),
    supersedes_evidence_id: z.string().nullable(),
    channel: Channel,
    history_id: z.string(),
    created_at: answeredInstant,
    created_by_actor_id: z.string(),
  })
  .meta({ id: "EvidenceRow" });

/** Why a bound Version is stale (docs/documents.md, Versions on Cases). */
export const staleReasons = ["newer_version", "source_changed"] as const;

/**
 * A Check's newest run over an Evidence item or a Requirement (A; docs/assisted-submission.md, What
 * people see): the run, its Check by id and name, its result, and the engine's sentences for the
 * requester and the reviewer.
 */
export const EvidenceCheck = z
  .object({
    check_run_id: z.string(),
    check_id: z.string(),
    check_name: z.string(),
    /** Null while the sample keeps it hidden (docs/assisted-submission.md, Sampling). */
    result: z.enum(checkRunResults).nullable(),
    requester_sentence: z.string().nullable(),
    reviewer_sentences: z.array(z.string()),
    /**
     * The engine's line on how often reviewers agreed with the Check over its newest 60 scored runs
     * under the run's own adapter, model, and track, counted over every Case so every reader reads
     * the same figures; null for a hidden result and beside the reader's own submission.
     */
    track_record: z.string().nullable(),
    /**
     * When the value it compared was taken from the very file it read (wave 7): the engine's
     * sentence, "Amount was taken from the quote.", which no reader takes for an agreement; else null.
     */
    taken: z.string().nullable(),
  })
  .meta({ id: "EvidenceCheck" });
export type EvidenceCheck = z.infer<typeof EvidenceCheck>;

/**
 * An Evidence item with what a reader needs beside its row: the Document and Version it binds (null
 * when the caller cannot see the Document, and for Evidence that is not a Document Version), the
 * Form a response answers, the file and version as a person reads them, and its standing as the
 * evaluation reads it: stale, and the item that superseded it.
 */
export const EvidenceItem = EvidenceRow.extend({
  document_id: z.string().nullable(),
  document_name: z.string().nullable(),
  document_type_slug: z.string().nullable(),
  document_type_name: z.string().nullable(),
  version_number: z.int().nullable(),
  current_version_id: z.string().nullable(),
  version_status: z.enum(versionStatuses).nullable(),
  content_type: z.string().nullable(),
  size_bytes: z.int().nullable(),
  original_name: z.string().nullable(),
  has_text: z.boolean().nullable(),
  form_id: z.string().nullable(),
  form_name: z.string().nullable(),
  /** The file's kind and size: "PDF, 240 KB". */
  file_text: z.string().nullable(),
  /** "Version 2, replaces version 1", when the Document has more than one Version. */
  version_text: z.string().nullable(),
  stale: z.enum(staleReasons).nullable(),
  /** Why it is stale as a person reads it, from the engine: "The quote changed after it was added." */
  stale_sentence: z.string().nullable(),
  superseded_by_evidence_id: z.string().nullable(),
  /** "The quote was replaced by a newer version.", from the engine, when a later item superseded it. */
  superseded_sentence: z.string().nullable(),
  /**
   * The newest run of each Check that read this item: a document's Version, or the intake Form's
   * response; empty when none did (A).
   */
  checks: z.array(EvidenceCheck),
  /** Where an uploaded file's document type came from (wave 7), null for any other item. */
  type_source: z.enum(typeSources).nullable(),
  /**
   * The engine's line on how its type was set, when not by a rule: "Chosen by Riley Requester,
   * suggested by a check." (wave 7); null otherwise.
   */
  type_sentence: z.string().nullable(),
}).meta({ id: "EvidenceItem" });
export type EvidenceItem = z.infer<typeof EvidenceItem>;

/** The Record a reference value names, for a link to its page (wave 7). */
export const RecordLink = z
  .object({ record_id: z.string(), object_slug: z.string() })
  .meta({ id: "RecordLink" });

/** One fact of a Case or a Record as a person reads it, rendered as the Audit package and the emailed page print it. */
export const Fact = z
  .object({
    slug: z.string(),
    label: z.string(),
    text: z.string(),
    /**
     * Where its value came from when a person did not type it (wave 7): the engine's words, "from
     * the quote, accepted by Riley Requester"; null when typed.
     */
    source: z.string().optional(),
  })
  .meta({ id: "Fact" });

/**
 * An access code an External Participant enters before their page shows what a Requirement asking
 * for one asks (wave 7; DECISIONS.md, outside participants get an access-code level of identity
 * proof), as the case answers it for each person asked: not set, set by whom and when, or locked
 * after too many wrong tries, and whether the reader may set it. Never the code.
 */
export const AccessCodeState = z
  .object({
    actor_id: z.string(),
    name: z.string(),
    state: z.enum(accessCodeStates),
    set_by_name: z.string().nullable(),
    set_at: answeredInstant.nullable(),
    /** An ask of theirs is open and its email waits for the code, which OfRecord sends once one is set. */
    waiting: z.boolean(),
    may_set: z.boolean(),
  })
  .meta({ id: "AccessCodeState" });

/**
 * The one representation of a Case (docs/api-surface.md, `get-case`): its row, the Record's display
 * name as its title, the Process's name, the facts as a person reads them, the evaluation, the open
 * Assignments, the Evidence with the items a decision cites, and the Decisions. `get-case` answers it, a command answers it with
 * its history id, and a 409's `current` is it.
 */
export const CaseDetail = z
  .object({
    case: CaseRow,
    title: z.string(),
    process_name: z.string(),
    /** The number of the Process version the Case runs under, or ran under as of an instant. */
    process_version_number: z.int(),
    facts: z.array(Fact),
    /**
     * Each value the case holds, its own Attributes' and its Record's, by Attribute key, as a
     * record's `values` carry them: what a fact's field opens with to change it (wave 7).
     */
    values: z.record(z.string(), z.unknown()),
    /**
     * Each open Requirement no one is able to act on, by the engine's stored verdict (wave 7): why,
     * for a reader who manages assignments and may fix it, and who may, for anyone else, each the
     * engine's sentence. "No one holds the Program officer role."; "Someone who manages assignments
     * in Purchasing can reassign Site visit."
     */
    no_one_able: z.array(
      z.object({
        requirement_id: z.string(),
        reason: z.string().nullable(),
        who_may_fix: z.string(),
      }),
    ),
    evaluation: Evaluation,
    assignments: z.array(AssignmentRow),
    evidence: z.array(EvidenceItem),
    /**
     * The Evidence a decision cites, in every channel: every current item on the case, those added
     * toward no requirement first, then by requirement in the case's order.
     */
    decision_evidence_ids: z.array(z.string()),
    decisions: z.array(DecisionRow),
    /** The engine's line above any Check result, when an Evidence item carries one; else null (A). */
    check_advice: z.string().nullable(),
    /** By Requirement id, the newest run of each of its Checks that read no file (A). */
    requirement_checks: z.record(z.string(), z.array(EvidenceCheck)),
    /** By pending Requirement id, the engine's line about a Check that may decide it; none where none applies (A). */
    requirement_check_notes: z.record(z.string(), z.string()),
    /** The setting of the Process's asks on a Return; null when a Return names none (A). */
    return_asks_setting: z.enum(checkSettings).exclude(["decide"]).nullable(),
    /** By reopened Requirement id, the asks of the Return that reopened it, with their standing (A). */
    returned_asks: z.record(z.string(), ReturnedAsks),
    /**
     * By submission Requirement id, what a submission is checked for, as `get-assignment`'s
     * `checked_for` says it, so the step opens with it in one read (A); none as of an instant.
     */
    checked_for: z.record(z.string(), z.string()),
    /**
     * By the id of an acknowledgement a delivery failure raised, what the reader is told on it: the
     * engine's sentence of what happened and what they can do, the address the notice went to when
     * the reader is a Member, and the requirement whose notice failed when the reader may reassign
     * it; none as of an instant.
     */
    delivery_failures: z.record(
      z.string(),
      z.object({
        sentence: z.string(),
        address: z.string().nullable(),
        reassign_requirement_id: z.string().nullable(),
        /** The failure, which `send-notice-again` names (wave 5). */
        delivery_failure_id: z.string(),
        /**
         * Whether the reader may send the notice again: they may reassign it and the person did not
         * mark it as spam; and whether its address may be corrected there, an External Participant's.
         */
        may_send_again: z.boolean(),
        address_correctable: z.boolean(),
        /**
         * Whether the address bounces or is blocked for good (a hard bounce, a suppressed address),
         * so the notice goes again only to a corrected one (wave 5 fix phase); a Member's is not sent
         * to at all until it changes, so `may_send_again` is false for them. A soft bounce is not.
         */
        address_failing: z.boolean(),
        /**
         * After a soft failure (a full mailbox), when the notice may go again unchanged; null when it
         * may now, or the failure was no soft one (wave 5 fix phase).
         */
        send_again_after: answeredInstant.nullable(),
      }),
    ),
    /**
     * Whether the caller follows the case (ADR 0012): by an explicit Follow, or by taking part in
     * it unless they unfollowed it. A followed case's decisions and comments reach their inbox.
     */
    following: z.boolean(),
    /**
     * For each External Participant asked on a Requirement that needs an access code (wave 7), where
     * their code stands and whether the reader may set it; empty when none is asked for one.
     */
    access_codes: z.array(AccessCodeState),
  })
  .meta({ id: "CaseDetail" });
export type CaseDetail = z.infer<typeof CaseDetail>;

/**
 * A `list-cases` row's summary, built from the projections, never from the evaluation
 * (docs/api-surface.md): the active Stages, the Requirements someone is asked to act on with who is
 * asked, and whether anything is overdue.
 */
const CaseListSummary = z
  .object({
    active_stages: z.array(z.object({ id: z.string(), name: z.string() })),
    open_requirements: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        due_at: answeredInstant.nullable(),
        /** Its deadline, from the engine, to follow whom it waits on: "Due 3 May 2026". */
        due_text: z.string().nullable(),
        /** The same, as a phone's row has room for: "3 May", with its year only in another year. */
        due_short: z.string().nullable(),
        overdue: z.boolean(),
        waiting_on_actor_ids: z.array(z.string()),
        waiting_on_role: z.string().nullable(),
        /** Whether it waits on the caller, as `assignee_actor_id=me` and the inbox decide it. */
        waiting_on_you: z.boolean(),
        /** Whom it waits on, from the engine, to follow its name: "waiting on you or Sam Lee". */
        waiting_on: z.string(),
        /** The same, short, for a table cell or a one-line row: "You or Approver role", "No one". */
        waiting_on_short: z.string(),
        /** Whether no one is able to act on it: no open assignment names anyone or asks anyone. */
        no_one_able: z.boolean(),
        /** Why, when no one can, from the engine: "No one holds the Program officer role." */
        no_one_able_reason: z.string().nullable(),
      }),
    ),
    overdue: z.boolean(),
    /** Whether the caller follows the case now (ADR 0012); false as of an earlier instant. */
    following: z.boolean(),
    /**
     * Whether the caller may remind the people the case waits on: they started it, or they manage
     * assignments in its project (the engine's rule); false as of an earlier instant.
     */
    may_remind: z.boolean(),
  })
  .meta({ id: "CaseListSummary" });

export const CaseListItem = CaseRow.extend({
  title: z.string(),
  process_name: z.string(),
  summary: CaseListSummary,
  /** How many comments on the case the caller has not read; 0 unless they follow it. */
  unread_comments: z.int(),
  /**
   * The newest comment on the case the caller has not read, as `list-unread-cases` names it: null
   * when none is, when they do not follow the case, and as of an earlier instant. Mark as read
   * reads through it.
   */
  last_comment_at: answeredInstant.nullable(),
}).meta({ id: "CaseListItem" });
export type CaseListItem = z.infer<typeof CaseListItem>;

/** `list-cases` filters as a query string carries them; a saved View derives its own (views.ts). */
const caseFilters = {
  process_id: rowId.optional(),
  final_state: z.enum(caseStates).optional(),
  assignee_actor_id: actorOrMe.optional(),
  /**
   * The cases waiting on a Role's pool, by the Role's name: an open assignment that asks anyone
   * holding it, as a row says "Finance role" (wave 7, RL-4).
   */
  waiting_on_role: z.string().trim().min(1).max(200).optional(),
  overdue: queryBoolean,
  /**
   * Active cases where a notice did not reach its person (bounced, blocked, marked as spam, or not
   * opened before it expired) and the acknowledgement raised for it, or else the assignment, is still open.
   */
  delivery_failed: queryBoolean,
  /** Cases with an open requirement no one is able to act on: no open assignment names or asks anyone. */
  no_one_able: queryBoolean,
  /** The cases a person started, or `me`: the member an app filed it for, else who started it. */
  started_by: actorOrMe.optional(),
  /** The cases the caller follows, or does not. */
  following: queryBoolean,
  stage_id: definitionRef.optional(),
  requirement_id: definitionRef.optional(),
  milestone_id: definitionRef.optional(),
  record_id: rowId.optional(),
  /** A Party's Cases: those whose Record is the Party, or whose Record or Case holds it in a current reference. */
  party_record_id: rowId.optional(),
  started_from: optionalInstant,
  started_until: optionalInstant,
};

/** The case query's tree over Cases, as `list-cases` and a package of several take it. */
const caseQueryFilter = filterFor("cases").optional();

/** What the case list shows: a View's filters, its filter tree, and the search, as `list-cases` takes them. */
export const caseListFilter = z.strictObject({
  ...caseFilters,
  /**
   * The case query's tree, joined with AND to the flat filters (docs/api-surface.md, The case
   * query), as JSON or its JSON text in a query string.
   */
  filter: caseQueryFilter,
  q: searchQuery.optional(),
});

export const listCases = contract({
  name: "list-cases",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases",
  // The case list's filter (`caseListFilter`), and what only a read of the list takes.
  input: caseListFilter.extend({
    project_id: rowId,
    /** The Cases running under one Process version; not a View's filter. */
    process_version_id: rowId.optional(),
    /** The list as it stood at an instant: state, Stages, waits, and values then. */
    as_of: optionalInstant,
    ...caseOrderAndGroups,
    sort: caseOrderAndGroups.sort.default("created"),
    direction: caseOrderAndGroups.direction.default("asc"),
    group: caseOrderAndGroups.group.default("none"),
    /** Attributes whose values each row carries, for the list's columns (`attribute:<id>`). */
    columns: z.array(attributeKey).max(20).optional(),
    ...pageInput,
  }),
  output: countedPage(CaseListItem).extend({
    /** On the first page, what the count covers: the cases the caller can read now, and when. */
    coverage: QueryCoverage.nullable(),
    /** On the first page of a grouped list, how many cases each group holds, in group order. */
    group_totals: z
      .array(
        z.object({
          key: z.string(),
          name: z.string(),
          total: z.int(),
          /** How many of the group's cases also show in another group, by a field of several values. */
          shared: z.int(),
        }),
      )
      .nullable(),
    /**
     * In a grouped list, the group each row is in by its id, as `group_totals` keys it ("" for no
     * value): a row's place in this list, not a field of the Case.
     */
    group_keys: z.record(z.string(), z.string()).nullable(),
    /** In a sub-grouped list, the sub-group each row is in within its group, by its id. */
    sub_group_keys: z.record(z.string(), z.string()).nullable(),
    /** The Attribute columns asked for, by row id, then `attribute:<id>`, as a person reads them. */
    column_values: z.record(z.string(), z.record(z.string(), z.string())).nullable(),
    /** On the first page of a sub-grouped list, how many each sub-group within each group holds. */
    sub_group_totals: z
      .array(
        z.object({
          group_key: z.string(),
          key: z.string(),
          name: z.string(),
          total: z.int(),
          shared: z.int(),
        }),
      )
      .nullable(),
    /**
     * In a list grouped by a field of several values, where a Case shows in each of its groups, as
     * Linear shows an issue under each label: each row's group and sub-group, in the page's order,
     * one for each row of `items`, which then repeats a Case once per group. Null otherwise.
     */
    placements: z
      .array(z.object({ id: z.string(), group_key: z.string(), sub_group_key: z.string() }))
      .nullable(),
  }),
  permissions: ["project.read"],
  description:
    "The cases of a project, each with its title, its active stages, the steps someone is asked to act on and who is asked, whether anything is overdue, and how many of its comments the caller has not read when they follow it. Delivery failed keeps the active cases where a notice did not reach its person and that is not yet sorted out. The first page says how many cases match, and how many each group holds when grouped. Sorted by creation or by last change, and grouped by process or state when asked, each group whole before the next. Waiting on someone means their own assignments and those waiting on a role they hold that they may act on. A party's cases are those about it or holding it in a current value. A search matches a case's number, or text in its title.",
});

export const getCase = contract({
  name: "get-case",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}",
  input: z.strictObject({ project_id: rowId, case_id: rowId, as_of: optionalInstant }),
  output: CaseDetail,
  permissions: ["project.read"],
  description:
    "One case with its `evaluation`: stages, steps with status and what remains, milestones, open assignments, evidence, and decisions.",
});

export const explainCase = contract({
  name: "explain-case",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/explain",
  input: z.strictObject({ project_id: rowId, case_id: rowId }),
  output: z.object({
    blockers: z.array(z.string()),
    requirements: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        status: z.enum(requirementStatuses),
        why_required: z.string(),
        explanation: z.string(),
        /** The commands the caller may run on it. */
        actions: z.array(z.string()),
        /** Why the caller may act on it; null when they may not. */
        why_you_may_act: z.string().nullable(),
      }),
    ),
    /** How the case ended, as the engine says it ("This case ended on 4 May 2026 as approved."); null while it is active. */
    ended_sentence: z.string().nullable(),
  }),
  permissions: ["project.read"],
  description:
    "Plain-language answers: what blocks completion, why each step applies, and why the caller may act.",
});

export const getCaseHistory = contract({
  name: "get-case-history",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/history",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    as_of: optionalInstant,
    ...pageInput,
  }),
  output: page(HistoryEntryPublic),
  permissions: ["project.read"],
  description: "Every command applied to the case, in order.",
});

export const listCaseReaders = contract({
  name: "list-case-readers",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/readers",
  input: z.strictObject({ project_id: rowId, case_id: rowId, ...pageInput }),
  output: page(z.object({ actor_id: z.string(), display_name: z.string() })),
  permissions: ["project.read"],
  description:
    "The active members who can read the case, by name: those a comment on it can mention.",
});

/** How many values a count asks about at once: a closed list's, or the first page of a search's. */
const MAX_COUNTED_VALUES = 100;

/**
 * What a filter menu's count asks of `subject`'s rows (schemas D-11): one field, a built-in one it
 * counts value by value (`countableFields`) or an Attribute, and some of its values.
 */
export const valueCountInput = (subject: "cases" | "records") => {
  const error =
    "Choose a field to count: a built-in field with a list of values, or attribute:<id or slug>.";
  /** An Attribute, by id or slug: `attribute:<id or slug>`. */
  const attribute = z.templateLiteral([ATTRIBUTE_FIELD, z.union([z.uuid(), slug])], { error });
  const [first, ...rest] = countableFields(subject);
  return {
    /** The field counted: a built-in one of a closed set, a person, a Record, or yes or no, or an Attribute. */
    field: first ? z.union([z.enum([first, ...rest]), attribute], { error }) : attribute,
    /** The values counted, each as a condition names it: an option's, a Process's, a person's, or a Record's id, `me`, or `true` and `false`. */
    values: z.array(z.string().min(1).max(SLUG_LENGTH_MAX)).min(1).max(MAX_COUNTED_VALUES),
  };
};

/** How many rows hold each value asked about, and none. */
export const ValueCounts = z.object({
  /** The field as stored: an Attribute named by slug comes back as `attribute:<id>`. */
  field: z.string(),
  /** Each value asked about and how many rows hold it, in the order asked. */
  items: z.array(z.object({ value: z.string(), count: z.int() })),
  /** How many hold no value, where the field can be empty; null where it cannot. */
  empty: z.int().nullable(),
  coverage: CountCoverage,
});

/**
 * Per-value counts for a filter menu, as Linear's filter search says "Status › Backlog · 1 issue":
 * over the Cases the list's other filters keep (the caller leaves out the field's own condition),
 * at its instant, among those the caller can read.
 */
export const countCaseValues = contract({
  name: "count-case-values",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/case-values",
  input: caseListFilter.extend({
    project_id: rowId,
    as_of: optionalInstant,
    ...valueCountInput("cases"),
  }),
  output: ValueCounts,
  permissions: ["project.read"],
  description:
    "How many of the cases a list's filters keep hold each of some values of one field, and how many hold none, at an instant if one is given, counted over the cases the caller can read. A filter menu shows them beside each value.",
});

/**
 * The cases of every open Project of the Organization the caller can read that a search finds,
 * ranked across them in one order, as Linear's search answers one ranked list over the workspace: the command palette's
 * matching cases and the search page read it.
 */
export const searchCases = contract({
  name: "search-cases",
  group: "cases",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/cases",
  input: z.strictObject({
    q: searchQuery,
    limit: limitUpTo(50, 10),
  }),
  output: z.object({
    items: z.array(CaseListItem),
    /** How many cases match in all, of which `items` are the best. */
    total: z.int(),
  }),
  permissions: [],
  description:
    "The cases a search finds in every open project of the organization the caller can read, best first: the case with the number typed, then those whose title starts with the words, then those whose title holds them, then those holding the words in any order, the active before the ended and the most recently changed first within each. Each row is as the case list answers it, with its project, and the answer says how many match in all.",
});

export const caseContracts = [
  listCases,
  searchCases,
  countCaseValues,
  getCase,
  explainCase,
  getCaseHistory,
  listCaseReaders,
];
