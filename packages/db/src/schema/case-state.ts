import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { attributes } from "./attributes.ts";
import { caseHistory, cases } from "./cases.ts";
import {
  createdAt,
  emptyUuidArray,
  id,
  nonEmptySubsetOf,
  searchVector,
  timestamptz,
  updatedAt,
} from "./columns.ts";
import { documentVersions } from "./documents.ts";
import { formResponses } from "./forms.ts";
import { records } from "./objects.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const requirementKinds = ["review", "approval", "submission", "acknowledgement"] as const;
/** The kinds a delegation may name (2): an acknowledgement is personal and never delegated. */
export const delegableKinds = ["review", "approval", "submission"] as const;
export const enforcements = ["mandatory", "standard", "strict"] as const;
export const requirementStatuses = [
  "not_applicable",
  "open",
  "satisfied",
  "waived",
  "vetoed",
  "withdrawn",
] as const;
export const requirementOrigins = ["definition", "added", "condition"] as const;
export const assignmentStatuses = ["open", "completed", "no_longer_needed", "cancelled"] as const;
export const outcomeEffects = [
  "satisfies",
  "returns",
  "rejects",
  "vetoes",
  "satisfies_with_condition",
] as const;
export const evidenceKinds = ["document", "form_response"] as const;
/** Where an uploaded file's document type came from (wave 7), as `packages/schemas` lists them. */
export const typeSources = ["only_type", "file_name", "check", "person"] as const;
/** The lists equal `@ofrecord/schemas`' (docs/data-model.md, History and Decisions). */
export const identificationMethods = [
  "signed_in",
  "email_link",
  "email_link_signed_in",
  "participant_link",
  "participant_link_code",
  "chat_connected",
  "chat_same_tenant",
  "api_token",
  "check",
  "system",
  /** A Decision an Agent OfRecord runs records as its own Actor (ADR 0017, section 7). */
  "agent",
  /** A Decision an App records through its Installation's credential (ADR 0014, section 1). */
  "app",
] as const;

/** What a sign-in's methods and class make of it (docs/security.md, Identification at decision). */
export const signInFactors = ["multi", "single"] as const;
export const openChannels = ["web", "email", "teams", "slack"] as const;
export const noticeChannels = ["email", "teams", "slack"] as const;

export const caseRequirements = pgTable(
  "case_requirements",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    /** The Requirement id in the Process definition. */
    requirementId: text("requirement_id").notNull(),
    kind: text("kind", { enum: requirementKinds }).notNull(),
    enforcement: text("enforcement", { enum: enforcements }).notNull(),
    status: text("status", { enum: requirementStatuses }).notNull(),
    /**
     * The evaluation reads this Requirement as awaiting reconfirmation, which `status` stores as
     * satisfied: still to be worked, so a passed deadline makes the Case overdue.
     */
    awaitingReconfirmation: boolean("awaiting_reconfirmation").notNull().default(false),
    origin: text("origin", { enum: requirementOrigins }).notNull(),
    /** For added Requirements and Conditions. */
    spec: jsonb("spec").$type<Record<string, unknown>>(),
    openedAt: timestamptz("opened_at"),
    dueAt: timestamptz("due_at"),
    /**
     * Its name as the evaluation reads it (the added spec's, else its version's), written with the
     * status: the one name a list shows and a search matches (wave 7).
     */
    name: text("name"),
    /**
     * Since when the evaluation reads it as pending and asking no one, so no one can act on it; null
     * otherwise (wave 7, CL-1). Each change is also a `case.requirement_unattended` event, which a
     * read as of an instant follows.
     */
    noOneAbleSince: timestamptz("no_one_able_since"),
    /** Why, as the service found it when it began or last changed (`StoredCause` in the service). */
    noOneAbleCause: jsonb("no_one_able_cause").$type<Record<string, unknown>>(),
    /**
     * Since when its deadline is paused while a Return it made waits (owner decision 2026-10-21);
     * null while it runs. Paused, it is neither overdue nor due soon.
     */
    pausedAt: timestamptz("paused_at"),
    createdByHistoryId: uuid("created_by_history_id").notNull(),
    closedByHistoryId: uuid("closed_by_history_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_requirements", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.createdByHistoryId, (): Scoped => caseHistory),
      c.ref(t.closedByHistoryId, (): Scoped => caseHistory),
      c.oneOf(t.kind, requirementKinds),
      c.oneOf(t.enforcement, enforcements),
      c.oneOf(t.status, requirementStatuses),
      c.oneOf(t.origin, requirementOrigins),
      c.unique(t.caseId, t.requirementId),
      // Why no one is able to act is kept exactly while no one is (db K-2).
      c.check("no_one_able", sql`(${t.noOneAbleSince} is null) = (${t.noOneAbleCause} is null)`),
      c.index(t.createdByHistoryId),
      c.index(t.closedByHistoryId),
      // The case search's open requirement names (wave 7), project_id in the index as in the title's.
      index("case_requirements_open_name_trgm_idx")
        .using("gin", t.projectId, t.name.op("gin_trgm_ops"))
        .where(sql`${t.status} = 'open'`),
    ];
  },
);

/** A projection: one per Case Requirement per designated Actor, or one with a null assignee. */
export const assignments = pgTable(
  "assignments",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id").notNull(),
    /** Null means any eligible Actor. */
    assigneeActorId: uuid("assignee_actor_id"),
    /** The Role a pool Assignment waits on; null when an Actor is named. */
    assigneeRole: text("assignee_role"),
    /**
     * Who a pool Assignment does not ask although they hold its Role: separation of duties bars
     * them, or they already decided. Empty when an Actor is named.
     */
    barredActorIds: uuid("barred_actor_ids").array().notNull().default(emptyUuidArray),
    dueAt: timestamptz("due_at"),
    status: text("status", { enum: assignmentStatuses }).notNull().default("open"),
    completedByHistoryId: uuid("completed_by_history_id"),
    /**
     * When it closed, from the clock: the entry's instant for a command, the repair's own for a
     * projection repair, which names no entry. Null exactly while open.
     */
    closedAt: timestamptz("closed_at"),
    /**
     * Reminders sent while it waits, and the most it may be sent, its Process's or its
     * Organization's when it opened (docs/process-definition.md, Reminders); each sent is an
     * `assignment.reminded` event on its Case.
     */
    remindersSent: integer("reminders_sent").notNull().default(0),
    remindersMax: integer("reminders_max").notNull().default(0),
    /**
     * When the last reminder went out, from the clock; null before the first. A reminder job that
     * finds the reminder it would send is not newer sends nothing, so a chain started again after
     * a deadline moved never sends one twice.
     */
    remindedAt: timestamptz("reminded_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("assignments", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.caseRequirementId, (): Scoped => caseRequirements),
      c.actor(t.assigneeActorId),
      c.ref(t.completedByHistoryId, (): Scoped => caseHistory),
      c.oneOf(t.status, assignmentStatuses),
      c.check("assignee", sql`${t.assigneeActorId} is null or ${t.assigneeRole} is null`),
      c.check("reminders", sql`${t.remindersSent} >= 0 and ${t.remindersMax} >= 0`),
      c.check("closed", sql`(${t.status} = 'open') = (${t.closedAt} is null)`),
      c.index(t.assigneeActorId, t.status),
      c.index(t.caseRequirementId),
      c.index(t.caseId),
      // The case search's Roles an open pool waits on (wave 7).
      index("assignments_open_role_trgm_idx")
        .using("gin", t.projectId, t.assigneeRole.op("gin_trgm_ops"))
        .where(sql`${t.status} = 'open'`),
      c.index(t.completedByHistoryId),
      // My work and its count page the open few among mostly closed rows.
      index("assignments_open_idx").on(t.id).where(sql`${t.status} = 'open'`),
    ];
  },
);

/** Immutable except `superseded_by_history_id`, set once from null. */
export const decisions = pgTable(
  "decisions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id").notNull(),
    historyId: uuid("history_id").notNull(),
    requirementNameSnapshot: text("requirement_name_snapshot").notNull(),
    outcome: text("outcome").notNull(),
    effect: text("effect", { enum: outcomeEffects }).notNull(),
    actorId: uuid("actor_id").notNull(),
    actorDisplayNameSnapshot: text("actor_display_name_snapshot").notNull(),
    authority: text("authority").notNull(),
    onBehalfOfActorId: uuid("on_behalf_of_actor_id"),
    channel: text("channel").notNull(),
    rationale: text("rationale"),
    evidenceIds: uuid("evidence_ids").array().notNull().default(emptyUuidArray),
    policyVersionIds: uuid("policy_version_ids").array().notNull().default(emptyUuidArray),
    dueAtSnapshot: timestamptz("due_at_snapshot"),
    supersededByHistoryId: uuid("superseded_by_history_id"),
    /** Set on a reconfirmation: the Decision it affirms. */
    reconfirmsDecisionId: uuid("reconfirms_decision_id"),
    /** On a Check's Decision, the runs behind it (A). */
    checkRunIds: uuid("check_run_ids").array().notNull().default(emptyUuidArray),
    /** On a Return, the asks of the requester (A). */
    asks: jsonb("asks").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** How the person who recorded it was identified (docs/security.md, Identification at decision). */
    identificationMethod: text("identification_method", { enum: identificationMethods }).notNull(),
    /** The sign-in issuer the method rests on; null for a link, a token, a Check, or the System. */
    identityProvider: text("identity_provider"),
    /**
     * How the sign-in the method rests on was made, as the identity provider said (wave 5;
     * docs/security.md, Identification at decision): its `amr` methods, its `acr` class, when the
     * person signed in (`auth_time`), and what those make of it, `multi` or `single` factor, null
     * when the provider said neither. Null for a method that rests on no sign-in.
     */
    signInMethods: text("sign_in_methods").array(),
    signInContextClass: text("sign_in_context_class"),
    signedInAt: timestamptz("signed_in_at"),
    signInFactors: text("sign_in_factors", { enum: signInFactors }),
    /** Reserved for the high-assurance mode (owner decision 8): designed, not built, null today. */
    reauthenticatedAt: timestamptz("reauthenticated_at"),
    /** Reserved for the high-assurance mode: the meaning the signature carries. Null today. */
    signatureMeaning: text("signature_meaning"),
    occurredAt: timestamptz("occurred_at").notNull(),
    /** Its Requirement, Outcome, and reason's words for search (wave 6, slice K2). */
    searchVector: searchVector(
      sql`requirement_name_snapshot || ' ' || outcome || ' ' || coalesce(rationale, '')`,
    ),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("decisions", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.caseRequirementId, (): Scoped => caseRequirements),
      c.ref(t.historyId, (): Scoped => caseHistory),
      c.actor(t.actorId),
      c.actor(t.onBehalfOfActorId),
      c.ref(t.supersededByHistoryId, (): Scoped => caseHistory),
      c.ref(t.reconfirmsDecisionId, (): Scoped => decisions),
      c.oneOf(t.effect, outcomeEffects),
      c.check("asks", sql`jsonb_typeof(${t.asks}) = 'array'`),
      c.oneOf(t.identificationMethod, identificationMethods),
      c.oneOf(t.signInFactors, signInFactors),
      c.index(t.caseRequirementId),
      c.index(t.reconfirmsDecisionId),
      index("decisions_project_search_idx").using("gin", t.projectId, t.searchVector),
      // The decisions made under a policy version, which its page lists (wave 7, AU-9).
      index("decisions_policy_version_ids_idx").using("gin", t.policyVersionIds),
      c.index(t.caseId),
      c.unique(t.historyId),
      c.index(t.actorId),
      c.index(t.supersededByHistoryId),
    ];
  },
);

/**
 * The first open of an Assignment, or of a Document Version cited on the Case, by one person
 * (docs/audit-package.md, Certificate): a soft write, at most once per person per object, and
 * append-only. The Audit package's certificate prints it as Opened.
 */
export const caseOpens = pgTable(
  "case_opens",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    assignmentId: uuid("assignment_id"),
    documentVersionId: uuid("document_version_id"),
    /** The Version's Document, with the Version as one key, as Evidence names it. */
    documentId: uuid("document_id"),
    channel: text("channel", { enum: openChannels }).notNull(),
    openedAt: timestamptz("opened_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_opens", t);
    const v = documentVersions;
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.assignmentId, (): Scoped => assignments),
      foreignKey({
        name: "case_opens_document_version_id_fk",
        columns: [t.organizationId, t.documentId, t.documentVersionId],
        foreignColumns: [v.organizationId, v.documentId, v.id],
      }),
      c.actor(t.actorId),
      c.oneOf(t.channel, openChannels),
      c.check(
        "object",
        sql`(${t.assignmentId} is not null and ${t.documentVersionId} is null and ${t.documentId} is null) or (${t.assignmentId} is null and ${t.documentVersionId} is not null and ${t.documentId} is not null)`,
      ),
      uniqueIndex("case_opens_assignment_unique")
        .on(t.assignmentId, t.actorId)
        .where(sql`${t.assignmentId} is not null`),
      uniqueIndex("case_opens_version_unique")
        .on(t.caseId, t.documentVersionId, t.actorId)
        .where(sql`${t.documentVersionId} is not null`),
      c.index(t.caseId, t.openedAt),
    ];
  },
);

/**
 * When an Assignment's notice went out, and by which channel (docs/audit-package.md, Certificate):
 * the one narrow read of the notices, which are their recipient's alone (ADR 0012). Written by
 * triggers as a notice's email is sent or its Teams card first posted, with only the Assignment,
 * the channel, and the instant, never the recipient or the content; read as its Case; append-only.
 */
export const assignmentNotices = pgTable(
  "assignment_notices",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    assignmentId: uuid("assignment_id").notNull(),
    channel: text("channel", { enum: noticeChannels }).notNull(),
    sentAt: timestamptz("sent_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("assignment_notices", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.assignmentId, (): Scoped => assignments),
      c.oneOf(t.channel, noticeChannels),
      c.index(t.caseId, t.sentAt),
      c.index(t.assignmentId),
    ];
  },
);

export const evidence = pgTable(
  "evidence",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    caseRequirementId: uuid("case_requirement_id"),
    kind: text("kind", { enum: evidenceKinds }).notNull(),
    documentVersionId: uuid("document_version_id"),
    /** The Version's Document, which the Document's read policy reads (docs/data-model.md). */
    documentId: uuid("document_id"),
    formResponseId: uuid("form_response_id"),
    role: text("role"),
    supersedesEvidenceId: uuid("supersedes_evidence_id"),
    /**
     * Where an uploaded file's document type came from (wave 7): the only type the requirement
     * could take (`only_type`), its file's name, a Check's proposal, or the person's choice; null
     * for any other item. A proposal the person submitted keeps its source.
     */
    typeSource: text("type_source", { enum: typeSources }),
    /** The Check run that proposed the type; a run made before the case, kept with no reference. */
    typeCheckRunId: uuid("type_check_run_id"),
    /**
     * The upload a new file was reserved as, which the Check runs over it before it bound name
     * (`ref.file_ids`), so the case shows them beside its Version (wave 7, review B2).
     */
    uploadId: uuid("upload_id"),
    channel: text("channel").notNull(),
    historyId: uuid("history_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("evidence", t);
    const v = documentVersions;
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.caseRequirementId, (): Scoped => caseRequirements),
      foreignKey({
        name: "evidence_document_version_id_fk",
        columns: [t.organizationId, t.documentId, t.documentVersionId],
        foreignColumns: [v.organizationId, v.documentId, v.id],
      }),
      c.ref(t.formResponseId, (): Scoped => formResponses),
      c.ref(t.supersedesEvidenceId, (): Scoped => evidence),
      c.ref(t.historyId, (): Scoped => caseHistory),
      c.oneOf(t.kind, evidenceKinds),
      c.oneOf(t.typeSource, typeSources),
      c.check("type_check_run", sql`${t.typeCheckRunId} is null or ${t.typeSource} = 'check'`),
      c.check(
        "payload",
        sql`(${t.kind} = 'document' and ${t.documentVersionId} is not null and ${t.documentId} is not null and ${t.formResponseId} is null) or (${t.kind} = 'form_response' and ${t.formResponseId} is not null and ${t.documentVersionId} is null and ${t.documentId} is null)`,
      ),
      c.index(t.caseId),
      c.index(t.caseRequirementId),
      c.index(t.documentVersionId),
      c.index(t.formResponseId),
      c.index(t.supersedesEvidenceId),
      c.index(t.historyId),
    ];
  },
);

/** Temporal: a new value closes the old one; contents are never updated (ADR 0001). */
export const attributeValues = pgTable(
  "attribute_values",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    attributeId: uuid("attribute_id").notNull(),
    recordId: uuid("record_id"),
    caseId: uuid("case_id"),
    value: jsonb("value").notNull(),
    /** The `record_id` of a reference value, a leakproof `uuid` a Party's Cases seek under row-level security. */
    referenceRecordId: uuid("reference_record_id").generatedAlwaysAs(
      sql`(value->>'record_id')::uuid`,
    ),
    ordinal: integer("ordinal").notNull().default(0),
    activeFrom: timestamptz("active_from").notNull(),
    activeUntil: timestamptz("active_until"),
    channel: text("channel").notNull(),
    /** Set when a command wrote the value. */
    historyId: uuid("history_id"),
    /**
     * The Attribute's `is_unique`, which every writer states (runtime R1-5); a statement-level check
     * refuses a value that differs from its Attribute's, and one left out is refused as null.
     */
    enforcedUnique: boolean("enforced_unique").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("attribute_values", t);
    return [
      ...c.scoped(),
      c.ref(t.attributeId, (): Scoped => attributes),
      c.ref(t.recordId, (): Scoped => records),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.historyId, (): Scoped => caseHistory),
      c.check("owner", sql`(${t.recordId} is not null) <> (${t.caseId} is not null)`),
      c.check("interval", sql`${t.activeUntil} is null or ${t.activeUntil} >= ${t.activeFrom}`),
      index("attribute_values_current_record_idx")
        .on(t.attributeId, t.recordId)
        .where(sql`${t.activeUntil} is null`),
      index("attribute_values_current_case_idx")
        .on(t.attributeId, t.caseId)
        .where(sql`${t.activeUntil} is null`),
      uniqueIndex("attribute_values_unique_current_value")
        .on(t.attributeId, t.value)
        .where(sql`${t.activeUntil} is null and ${t.enforcedUnique}`),
      index("attribute_values_current_reference_record_idx")
        .on(t.referenceRecordId)
        .where(sql`${t.activeUntil} is null`),
      c.index(t.recordId),
      c.index(t.caseId),
      c.index(t.historyId),
    ];
  },
);

/**
 * A delegation (2; docs/case-model.md, Authority): in one Project, `from` lets `to` decide
 * Requirements of `requirement_kinds` on their behalf from `starts_at` until `ends_at`, at most five
 * years on. A soft write, insert-only but for `revoked_at`, set once from null; the engine decides
 * by `now` which hold, so nothing else changes. An acknowledgement is personal and never delegated.
 */
export const delegations = pgTable(
  "delegations",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    fromActorId: uuid("from_actor_id").notNull(),
    toActorId: uuid("to_actor_id").notNull(),
    requirementKinds: text("requirement_kinds").array().notNull(),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    /**
     * The delegations made together across Projects (wave 7, SA-6), which revoke together; null
     * for one made alone.
     */
    groupId: uuid("group_id"),
    /**
     * The IANA time zone its days were named in, whose local midnights it starts and ends at; null
     * for UTC (wave 7, SA-6).
     */
    timeZone: text("time_zone"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("delegations", t);
    return [
      ...c.scoped(),
      c.actor(t.fromActorId),
      c.actor(t.toActorId),
      c.check("requirement_kinds", nonEmptySubsetOf(t.requirementKinds, delegableKinds)),
      c.check(
        "period",
        sql`${t.endsAt} > ${t.startsAt} and ${t.endsAt} <= ${t.startsAt} + interval '5 years'`,
      ),
      c.check("actors", sql`${t.fromActorId} <> ${t.toActorId}`),
      c.check("revoked", sql`${t.revokedAt} >= ${t.createdAt}`),
      c.index(t.projectId),
      c.index(t.toActorId, t.projectId),
      c.index(t.groupId),
      // A member's delegations in force, for when they are away (wave 7, SA-6).
      c.index(t.fromActorId, t.endsAt),
      c.check("time_zone", sql`length(${t.timeZone}) between 1 and 64`),
    ];
  },
);
