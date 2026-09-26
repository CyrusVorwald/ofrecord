import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { assignments } from "./case-state.ts";
import { cases } from "./cases.ts";
import { createdAt, emptyObject, id, oneOf, timestamptz, updatedAt } from "./columns.ts";
import { objects, records } from "./objects.ts";
import { processes } from "./processes.ts";
import {
  actorRef,
  createdBy,
  createdByActorId,
  members,
  organizationId,
  orgKey,
  orgRef,
  projectScope,
  type Scoped,
} from "./tenancy.ts";

export const viewTargets = ["cases", "records"] as const;

export const comments = pgTable(
  "comments",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    recordId: uuid("record_id"),
    parentCommentId: uuid("parent_comment_id"),
    body: text("body").notNull(),
    authorActorId: uuid("author_actor_id").notNull(),
    channel: text("channel").notNull(),
    /** The only soft delete: by the author; the row is preserved. */
    deletedAt: timestamptz("deleted_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("comments", t),
    createdBy("comments", t),
    projectScope("comments", t),
    orgRef("comments", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef("comments", t, t.recordId, (): Scoped => records, "record_id"),
    orgRef("comments", t, t.parentCommentId, (): Scoped => comments, "parent_comment_id"),
    actorRef("comments", t, t.authorActorId, "author_actor_id"),
    check("comments_subject_check", sql`(${t.caseId} is not null) <> (${t.recordId} is not null)`),
    index("comments_case_id_idx").on(t.caseId),
    index("comments_record_id_idx").on(t.recordId),
    index("comments_parent_comment_id_idx").on(t.parentCommentId),
  ],
);

export const views = pgTable(
  "views",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    target: text("target", { enum: viewTargets }).notNull(),
    processId: uuid("process_id"),
    objectId: uuid("object_id"),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    definitionSchemaVersion: integer("definition_schema_version").notNull(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    isShared: boolean("is_shared").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("views", t),
    createdBy("views", t),
    projectScope("views", t),
    orgRef("views", t, t.processId, (): Scoped => processes, "process_id"),
    orgRef("views", t, t.objectId, (): Scoped => objects, "object_id"),
    actorRef("views", t, t.ownerActorId, "owner_actor_id"),
    check("views_target_check", oneOf(t.target, viewTargets)),
    check(
      "views_subject_check",
      sql`(${t.target} = 'cases' and ${t.objectId} is null) or (${t.target} = 'records' and ${t.processId} is null)`,
    ),
    index("views_project_id_idx").on(t.projectId),
    index("views_owner_actor_id_idx").on(t.ownerActorId),
  ],
);

/**
 * Single use, bound to one Actor and one Assignment, stored hashed (docs/security.md). Carries its
 * Assignment's Project, so a Member sees only the links of the Projects it can see.
 */
export const magicLinks = pgTable(
  "magic_links",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    actorId: uuid("actor_id").notNull(),
    assignmentId: uuid("assignment_id").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("magic_links", t),
    createdBy("magic_links", t),
    projectScope("magic_links", t),
    actorRef("magic_links", t, t.actorId, "actor_id"),
    orgRef("magic_links", t, t.assignmentId, (): Scoped => assignments, "assignment_id"),
    unique("magic_links_token_hash_unique").on(t.tokenHash),
    index("magic_links_assignment_id_idx").on(t.assignmentId),
    index("magic_links_actor_id_idx").on(t.actorId),
  ],
);

export const notificationKinds = [
  "assigned",
  "reassigned",
  "returned",
  "overdue",
  "resent",
  "job_failed",
] as const;
export const notificationDropReasons = [
  "closed",
  "not_eligible",
  "no_email",
  "case_ended",
] as const;

/**
 * A record per notice, sent by a job through the email port (DECISIONS.md, notifications). The key
 * dedupes one notice per recipient per kind per Assignment. A notice is sent or dropped once.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null only for a job-failure notice about an Organization-level Document. */
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    assignmentId: uuid("assignment_id"),
    /** The recipient. */
    actorId: uuid("actor_id").notNull(),
    kind: text("kind", { enum: notificationKinds }).notNull(),
    key: text("key").notNull(),
    sendAfter: timestamptz("send_after").notNull().defaultNow(),
    sentAt: timestamptz("sent_at"),
    droppedAt: timestamptz("dropped_at"),
    dropReason: text("drop_reason", { enum: notificationDropReasons }),
    providerMessageId: text("provider_message_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("notifications", t),
    createdBy("notifications", t),
    projectScope("notifications", t),
    orgRef("notifications", t, t.caseId, (): Scoped => cases, "case_id"),
    orgRef("notifications", t, t.assignmentId, (): Scoped => assignments, "assignment_id"),
    actorRef("notifications", t, t.actorId, "actor_id"),
    check("notifications_kind_check", oneOf(t.kind, notificationKinds)),
    check("notifications_drop_reason_check", oneOf(t.dropReason, notificationDropReasons)),
    check("notifications_key_check", sql`length(${t.key}) between 1 and 512`),
    check("notifications_delivery_check", sql`${t.sentAt} is null or ${t.droppedAt} is null`),
    check("notifications_drop_check", sql`(${t.droppedAt} is null) = (${t.dropReason} is null)`),
    check(
      "notifications_provider_check",
      sql`${t.providerMessageId} is null or ${t.sentAt} is not null`,
    ),
    check(
      "notifications_subject_check",
      sql`(${t.kind} = 'job_failed') = (${t.assignmentId} is null)`,
    ),
    check("notifications_case_check", sql`${t.assignmentId} is null or ${t.caseId} is not null`),
    unique("notifications_organization_id_key_unique").on(t.organizationId, t.key),
    index("notifications_assignment_id_idx").on(t.assignmentId),
    index("notifications_actor_id_idx").on(t.actorId),
    index("notifications_case_id_idx").on(t.caseId),
  ],
);

/**
 * A signed-in browser: an opaque token stored hashed, revocable, with the identity provider's ID
 * token kept encrypted for the sign-out hint (docs/security.md, sessions). Read before a session
 * is bound through `app.session_token_hash`, like an emailed link through its hash.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    memberId: uuid("member_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The provider's ID token, encrypted through the KMS port; null when the provider issued none. */
    idTokenEncrypted: text("id_token_encrypted"),
    channel: text("channel").notNull().default("web"),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("sessions", t),
    createdBy("sessions", t),
    actorRef("sessions", t, t.actorId, "actor_id"),
    orgRef("sessions", t, t.memberId, (): Scoped => members, "member_id"),
    unique("sessions_token_hash_unique").on(t.tokenHash),
    index("sessions_actor_id_idx").on(t.actorId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

/** Append-only; what the case history does not record (docs/security.md). */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    organizationId: organizationId(),
    kind: text("kind").notNull(),
    actorId: uuid("actor_id"),
    channel: text("channel").notNull(),
    subjectKind: text("subject_kind"),
    subjectId: uuid("subject_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    occurredAt: timestamptz("occurred_at").notNull().defaultNow(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("audit_events", t),
    createdBy("audit_events", t),
    actorRef("audit_events", t, t.actorId, "actor_id"),
    index("audit_events_organization_id_occurred_at_idx").on(t.organizationId, t.occurredAt),
  ],
);

/** Delivery outbox for the event stream; not a source of truth. */
export const events = pgTable(
  "events",
  {
    id: id(),
    organizationId: organizationId(),
    type: text("type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    caseId: uuid("case_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamptz("occurred_at").notNull().defaultNow(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("events", t),
    createdBy("events", t),
    orgRef("events", t, t.caseId, (): Scoped => cases, "case_id"),
    index("events_organization_id_id_idx").on(t.organizationId, t.id),
    index("events_case_id_idx").on(t.caseId),
  ],
);

/**
 * Postgres job queue, claimed with `FOR UPDATE SKIP LOCKED` (ADR 0004). A worker holds a lease
 * (`locked_at`, `locked_by`) and every settle is guarded by `locked_by`; `key` dedupes identical
 * pending work. A job that ran out of attempts is completed with its error.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    organizationId: organizationId(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** Unique per Organization while the job is not completed. */
    key: text("key"),
    runAt: timestamptz("run_at").notNull().defaultNow(),
    lockedAt: timestamptz("locked_at"),
    lockedBy: text("locked_by"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    completedAt: timestamptz("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("jobs", t),
    createdBy("jobs", t),
    check("jobs_key_check", sql`${t.key} is null or length(${t.key}) between 1 and 512`),
    index("jobs_run_at_idx")
      .on(t.runAt)
      .where(sql`${t.completedAt} is null and ${t.lockedAt} is null`),
    index("jobs_locked_at_idx")
      .on(t.lockedAt)
      .where(sql`${t.completedAt} is null and ${t.lockedAt} is not null`),
    uniqueIndex("jobs_organization_id_key_pending_unique")
      .on(t.organizationId, t.key)
      .where(sql`${t.completedAt} is null and ${t.key} is not null`),
  ],
);

export const idempotencyStates = ["in_flight", "completed"] as const;

/**
 * Stored responses for writes that carry an `Idempotency-Key` (docs/api-surface.md): the first
 * request's status and body are replayed to a repeat with the same request hash. A row is written
 * in flight before the effect and completed once after it.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    key: text("key").notNull(),
    operation: text("operation").notNull(),
    /** SHA-256 of the operation name, the path fields, and the body. */
    requestHash: text("request_hash").notNull(),
    state: text("state", { enum: idempotencyStates }).notNull().default("in_flight"),
    status: integer("status"),
    response: jsonb("response").$type<unknown>(),
    startedAt: timestamptz("started_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("idempotency_keys", t),
    createdBy("idempotency_keys", t),
    actorRef("idempotency_keys", t, t.actorId, "actor_id"),
    check("idempotency_keys_state_check", oneOf(t.state, idempotencyStates)),
    check("idempotency_keys_key_check", sql`length(${t.key}) between 1 and 255`),
    check(
      "idempotency_keys_completed_check",
      sql`(${t.state} = 'completed') = (${t.status} is not null and ${t.response} is not null)`,
    ),
    unique("idempotency_keys_organization_id_actor_id_key_unique").on(
      t.organizationId,
      t.actorId,
      t.key,
    ),
    index("idempotency_keys_expires_at_idx").on(t.expiresAt),
  ],
);
