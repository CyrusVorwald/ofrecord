import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  emptyObject,
  emptyTextArray,
  emptyUuidArray,
  id,
  searchVector,
  timestamptz,
  updatedAt,
} from "./columns.ts";
import { formResponses } from "./forms.ts";
import { records } from "./objects.ts";
import { processes, processVersions } from "./processes.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const finalStates = ["approved", "closed", "rejected"] as const;

/** Registry names with underscores (docs/data-model.md). */
export const commands = [
  "start_case",
  "decide",
  "reconfirm",
  "add_evidence",
  "set_fact",
  "reevaluate",
  "add_requirement",
  "remove_requirement",
  "waive_requirement",
  "override_veto",
  "reassign",
  "reopen_requirement",
  "close_case",
  "reopen_case",
  "migrate_case",
  "remind",
] as const;

export const cases = pgTable(
  "cases",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    processId: uuid("process_id").notNull(),
    processVersionId: uuid("process_version_id").notNull(),
    recordId: uuid("record_id").notNull(),
    intakeFormResponseId: uuid("intake_form_response_id"),
    /** Per-Project display sequence from `projects.next_case_number`. */
    number: integer("number").notNull(),
    /** The Record's display name now, kept by the start and the record change path (a projection). */
    title: text("title").notNull(),
    /** The sequence of the last history entry; maintained by trigger as history is appended. */
    version: bigint("version", { mode: "number" }).notNull().default(0),
    finalState: text("final_state", { enum: finalStates }),
    startedAt: timestamptz("started_at").notNull(),
    endedAt: timestamptz("ended_at"),
    /**
     * The working calendar its deadlines count in, the Organization's when it started, kept
     * through a change of the Organization's until an administrator recomputes open deadlines
     * (wave 4); null counts in UTC, every day a working day.
     */
    calendar: jsonb("calendar"),
    /**
     * The ids of the Stages active now, as the engine's evaluation decides them (a projection):
     * written with each history entry and by a repair, which a move to a version without an entry
     * runs, so a list reads them rather than restating the engine's rule.
     */
    stageIds: text("stage_ids").array().notNull().default(emptyTextArray),
    /**
     * The request in the system that sent it (ADR 0014, section 3), and the slug of the App that
     * sent it, or null for a person; one Case per reference and sender in an Organization.
     */
    externalSource: text("external_source"),
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    externalApp: text("external_app"),
    /**
     * The Member an App filed the Case for (wave 5 exploratory X-S8): its starter as a Role pool and
     * separation of duties read one, and one who reads the Case. Null when a person started it.
     */
    requestedForActorId: uuid("requested_for_actor_id"),
    /** Its title's words, for closed cases found as precedent (wave 6, slice K2). */
    searchVector: searchVector(sql`title`),
    /**
     * Its own part of its Case mailbox address, 64 random bits as 16 hexadecimal characters, so the
     * address cannot be guessed from the case number (static review SB-4); never changed.
     */
    mailboxToken: text("mailbox_token")
      .notNull()
      .default(sql`substr(md5(gen_random_uuid()::text), 1, 16)`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("cases", t);
    return [
      ...c.scoped(),
      c.ref(t.processId, (): Scoped => processes),
      c.ref(t.processVersionId, (): Scoped => processVersions),
      c.ref(t.recordId, (): Scoped => records),
      c.ref(t.intakeFormResponseId, (): Scoped => formResponses),
      c.oneOf(t.finalState, finalStates),
      c.actor(t.requestedForActorId, "requested_for_actor_id"),
      c.check("ended", sql`(${t.finalState} is null) = (${t.endedAt} is null)`),
      c.check(
        "external_ref",
        sql`(${t.externalSource} is null) = (${t.externalId} is null) and (${t.externalSource} is not null or (${t.externalUrl} is null and ${t.externalApp} is null))`,
      ),
      uniqueIndex("cases_external_ref_unique")
        .on(t.organizationId, sql`coalesce(${t.externalApp}, '')`, t.externalSource, t.externalId)
        .where(sql`${t.externalSource} is not null`),
      c.unique(t.projectId, t.number),
      // With project_id in the index (btree_gin), a plain Project condition can be an index
      // condition beside the words, so a deployment that marks the text match leakproof reads one
      // index under the Project policy (static review DB-5). A GIN index has no column order.
      index("cases_project_search_idx")
        .using("gin", t.projectId, t.searchVector)
        .where(sql`${t.finalState} is not null`),
      c.index(t.processId),
      c.index(t.recordId),
      c.index(t.intakeFormResponseId),
      c.index(t.projectId, t.updatedAt, t.id),
      // The default list, its count, and the reads of active cases walk the open set alone.
      index("cases_open_project_updated_idx")
        .on(t.projectId, t.updatedAt, t.id)
        .where(sql`${t.finalState} is null`),
    ];
  },
);

/**
 * Who a Case is their own to: its starter, everyone an Assignment named, and everyone who decided.
 * Append-only, written by triggers on `cases`, `assignments`, and `decisions`; `own_case_ids()` reads
 * it for the ownership predicate (docs/tenancy-and-authorization.md, Case ownership).
 */
export const caseParticipants = pgTable(
  "case_participants",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_participants", t);
    return [...c.scoped(), ...caseActorKeys(c, t), c.index(t.actorId, t.caseId)];
  },
);

/** The keys of a row per Case and Actor: its Case, its Actor, and the pair once. */
export const caseActorKeys = (
  c: ReturnType<typeof constraints>,
  t: { caseId: AnyPgColumn; actorId: AnyPgColumn },
) => [c.ref(t.caseId, (): Scoped => cases), c.actor(t.actorId), c.unique(t.caseId, t.actorId)];

/**
 * Append-only; one row per command applied. `case_requirement_id` and `attribute_value_id`
 * reference rows the same command creates, so their keys are added deferrable in the custom
 * migration and the ids are minted before the transaction writes. A Decision names its entry by
 * `decisions.history_id`.
 */
export const caseHistory = pgTable(
  "case_history",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    processVersionId: uuid("process_version_id").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    command: text("command", { enum: commands }).notNull(),
    caseRequirementId: uuid("case_requirement_id"),
    attributeValueId: uuid("attribute_value_id"),
    actorId: uuid("actor_id").notNull(),
    authority: text("authority").notNull(),
    onBehalfOfActorId: uuid("on_behalf_of_actor_id"),
    channel: text("channel").notNull(),
    reason: text("reason"),
    /** Of the Requirement, on waive_requirement, override_veto, remove_requirement. */
    enforcement: text("enforcement"),
    requirementStatusesBefore: jsonb("requirement_statuses_before")
      .$type<Record<string, string>>()
      .notNull(),
    requirementStatusesAfter: jsonb("requirement_statuses_after")
      .$type<Record<string, string>>()
      .notNull(),
    milestonesBefore: text("milestones_before").array().notNull().default(emptyTextArray),
    milestonesAfter: text("milestones_after").array().notNull().default(emptyTextArray),
    /**
     * The ids of the Stages active after the entry, from the engine's evaluation, which a read as of
     * an instant takes from the last entry by then. No default: only the engine computes it.
     */
    stagesAfter: text("stages_after").array().notNull(),
    evidenceIds: uuid("evidence_ids").array().notNull().default(emptyUuidArray),
    policyVersionIds: uuid("policy_version_ids").array().notNull().default(emptyUuidArray),
    /** Postgres transaction id, returned to the client. */
    xid: text("xid").notNull().default(sql`pg_current_xact_id()::text`),
    occurredAt: timestamptz("occurred_at").notNull(),
    idempotencyKey: text("idempotency_key"),
    /** What the engine recorded with the command and needs back on reload (HistoryDetail in schemas). */
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    /** A: the `require` Check runs a submit rested on. */
    checkRunIds: uuid("check_run_ids").array().notNull().default(emptyUuidArray),
    /** A: each run a submit went past, with the reason (StoredCheckOverride in schemas). */
    checkOverrides: jsonb("check_overrides").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** A: the Actor whose session and grants the command ran under, beside `actor_id`, who issued it. */
    subjectActorId: uuid("subject_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_history", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.processVersionId, (): Scoped => processVersions),
      c.actor(t.actorId),
      c.actor(t.onBehalfOfActorId),
      c.actor(t.subjectActorId),
      c.oneOf(t.command, commands),
      c.check("sequence", sql`${t.sequence} >= 1`),
      c.check("check_overrides", sql`jsonb_typeof(${t.checkOverrides}) = 'array'`),
      c.unique(t.caseId, t.sequence),
      /**
       * The entry an Assignment opened with, found by its instant (`assignmentOpenedAt`): My work
       * orders by it, so it is read for every row the list keeps, not only those shown.
       */
      c.index(t.caseId, t.createdAt, t.sequence),
      /** A participant's latest entry, the People row's "Last acted" (2). */
      c.index(t.actorId, t.createdAt),
      /** Keys are per Actor and Organization (docs/api-surface.md). */
      uniqueIndex("case_history_idempotency_key_unique")
        .on(t.organizationId, t.actorId, t.idempotencyKey)
        .where(sql`${t.idempotencyKey} is not null`),
      // The entries that changed the case's Requirements, which a page's names read
      // (cases/history-names.ts, runtime R2-17); the predicate is the read's own.
      index("case_history_changes_idx")
        .on(t.caseId, t.sequence)
        .where(sql`jsonb_array_length(${t.detail}->'changes') > 0`),
    ];
  },
);
