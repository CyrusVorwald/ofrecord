import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { assignments } from "./case-state.ts";
import { caseActorKeys, cases } from "./cases.ts";
import { createdAt, emptyObject, id, timestamptz, updatedAt } from "./columns.ts";
import { forms } from "./forms.ts";
import { objects, records } from "./objects.ts";
import { policies } from "./policies.ts";
import { processes } from "./processes.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/**
 * What a View may target: Cases and an Object's Records, in a Project; and the Organization's audit
 * log (owner, 22 October), a View of no Project, read by whoever reads the audit log.
 */
export const viewTargets = ["cases", "records", "audit_events"] as const;

export const comments = pgTable(
  "comments",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    recordId: uuid("record_id"),
    parentCommentId: uuid("parent_comment_id"),
    authorActorId: uuid("author_actor_id").notNull(),
    channel: text("channel").notNull(),
    /** The only soft delete: by the author or a Project manager; the row is preserved. */
    deletedAt: timestamptz("deleted_at"),
    deletedByActorId: uuid("deleted_by_actor_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("comments", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.recordId, (): Scoped => records),
      c.ref(t.parentCommentId, (): Scoped => comments),
      c.actor(t.authorActorId),
      c.actor(t.deletedByActorId),
      c.check("subject", sql`(${t.caseId} is not null) <> (${t.recordId} is not null)`),
      c.check("deleted", sql`(${t.deletedAt} is null) = (${t.deletedByActorId} is null)`),
      // A case's comments in time order, which the unread counts read past a marker.
      c.index(t.caseId, t.createdAt),
      // The cases a person commented on, which they follow.
      c.index(t.authorActorId, t.caseId),
      c.index(t.recordId),
      c.index(t.parentCommentId),
    ];
  },
);

/** A row about one Comment, on its Case or Record, copied from it so the row is read as it is. */
const ofComment = () => ({
  id: id(),
  organizationId: organizationId(),
  projectId: uuid("project_id"),
  caseId: uuid("case_id"),
  recordId: uuid("record_id"),
  commentId: uuid("comment_id").notNull(),
});
const made = () => ({ createdAt: createdAt(), createdByActorId: createdByActorId() });

/** The constraints of a row about one Comment: its scope, its Comment and subject, and its order. */
function commentChild(
  c: ReturnType<typeof constraints>,
  t: {
    commentId: AnyPgColumn;
    caseId: AnyPgColumn;
    recordId: AnyPgColumn;
    createdAt: AnyPgColumn;
  },
) {
  return [
    ...c.scoped(),
    c.ref(t.commentId, (): Scoped => comments),
    c.ref(t.caseId, (): Scoped => cases),
    c.ref(t.recordId, (): Scoped => records),
    c.check("subject", sql`(${t.caseId} is not null) <> (${t.recordId} is not null)`),
    c.index(t.commentId, t.createdAt),
  ];
}

/**
 * Every body a Comment has had, its first included, append-only (docs/data-model.md, comments): its
 * body as of an instant is the newest version by then. The Case or Record is copied from the
 * Comment, so a version is read as its Comment is.
 */
export const commentVersions = pgTable(
  "comment_versions",
  { ...ofComment(), body: text("body").notNull(), ...made() },
  (t) => commentChild(constraints("comment_versions", t), t),
);

/**
 * Each time a thread was resolved or reopened (wave 7, CMP-6), append-only, as Linear's and GitHub's
 * resolve a conversation: the thread's state as of an instant is its newest row by then, so a read
 * as of then and the Audit package see it as it stood. The Case or Record is copied from the
 * Comment, so a row is read as its Comment is.
 */
export const commentResolutions = pgTable(
  "comment_resolutions",
  // `comment_id` is the thread's first comment; `resolved`, resolved or reopened.
  { ...ofComment(), resolved: boolean("resolved").notNull(), ...made() },
  (t) => commentChild(constraints("comment_resolutions", t), t),
);

/**
 * How far a Member has read a Case's comments (docs/data-model.md, Collaboration): one row per
 * Case and Actor, whose `read_through` only moves forward and is the only column that changes.
 */
export const caseReads = pgTable(
  "case_reads",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    readThrough: timestamptz("read_through").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_reads", t);
    return [...c.scoped(), ...caseActorKeys(c, t)];
  },
);

/**
 * A Member's own state of one inbox group (docs/data-model.md, Collaboration; ADR 0012): one row
 * per Actor and group, its own alone, written when they read, mark Done, or snooze it. A group is a
 * Case's notices (`case:<id>`), or one notice with no Case (`notice:<id>`). Read and Done are
 * high-water marks: a notice newer than `done_through` reopens a group that was Done, as Linear's
 * inbox does, and one newer than `read_through` makes it unread. A snooze hides the group until
 * `snoozed_until` unless a notice newer than `snoozed_at` arrives; its end stamps `unsnoozed_at`.
 */
export const inboxStates = pgTable(
  "inbox_states",
  {
    id: id(),
    organizationId: organizationId(),
    /** The group's Project; null for a notice about no Case. */
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    actorId: uuid("actor_id").notNull(),
    groupKey: text("group_key").notNull(),
    /** Notices at or before it are read; null when none is. */
    readThrough: timestamptz("read_through"),
    /** Notices at or before it are Done and leave the inbox; null when none is. */
    doneThrough: timestamptz("done_through"),
    snoozedUntil: timestamptz("snoozed_until"),
    snoozedAt: timestamptz("snoozed_at"),
    unsnoozedAt: timestamptz("unsnoozed_at"),
    markedUnreadAt: timestamptz("marked_unread_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("inbox_states", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.actor(t.actorId),
      c.unique(t.organizationId, t.actorId, t.groupKey),
      c.check("group_key", sql`${t.groupKey} ~ '^(case|notice|reminders):[0-9a-f-]{36}$'`),
      // A case's group names that case; any other names none (db D-12). The comparison is
      // null-safe, so a case group with no case is refused, not passed as unknown.
      c.check(
        "case",
        sql`(${t.caseId} is null and ${t.groupKey} not like 'case:%') or ${t.groupKey} is not distinct from 'case:' || ${t.caseId}::text`,
      ),
      c.check("snooze", sql`(${t.snoozedUntil} is null) = (${t.snoozedAt} is null)`),
    ];
  },
);

/**
 * A Member's explicit Follow or Unfollow of a Case (docs/data-model.md, Collaboration): one row per
 * Case and Actor, its own alone, overriding whether they follow it by taking part. Only `following`
 * changes.
 */
export const caseFollows = pgTable(
  "case_follows",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    following: boolean("following").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_follows", t);
    return [...c.scoped(), ...caseActorKeys(c, t)];
  },
);

/**
 * A Member's reminder about a Case, "Remind me" (wave 7, IW-7): one row per Case and Actor, its own
 * alone, as Linear keeps one reminder per issue and person. At `remind_at` the self-reminder job, as
 * the System Actor, deletes it and writes a `self_reminder` notice; setting another moves it, and
 * removing it deletes it.
 */
export const caseReminders = pgTable(
  "case_reminders",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    remindAt: timestamptz("remind_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_reminders", t);
    // `list-my-reminders` reads a person's still to come (review N1).
    return [...c.scoped(), ...caseActorKeys(c, t), c.index(t.actorId, t.remindAt)];
  },
);

export const views = pgTable(
  "views",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null only for a View of the audit log, which is the Organization's. */
    projectId: uuid("project_id"),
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
  (t) => {
    const c = constraints("views", t);
    return [
      ...c.scoped(),
      c.ref(t.processId, (): Scoped => processes),
      c.ref(t.objectId, (): Scoped => objects),
      c.actor(t.ownerActorId),
      c.oneOf(t.target, viewTargets),
      c.check(
        "subject",
        sql`(${t.target} = 'cases' and ${t.objectId} is null) or (${t.target} = 'records' and ${t.objectId} is not null and ${t.processId} is null) or (${t.target} = 'audit_events' and ${t.processId} is null and ${t.objectId} is null)`,
      ),
      c.check("project", sql`(${t.target} = 'audit_events') = (${t.projectId} is null)`),
      c.index(t.projectId),
      c.index(t.ownerActorId),
    ];
  },
);

/**
 * A reader's own display of a list (wave 6; docs/data-model.md, Collaboration): how they order,
 * group, and show the columns of a View or a built-in list, over the View's shared default, as
 * Linear keeps a `ViewPreferences` row per reader. `view_key` names the list: `view:<id>` for a
 * saved View, or a built-in list's key (`builtin:active`). Theirs alone, soft, with no history;
 * Reset deletes it. `insight` is the reader's own Insights reading, which slice V2 fills.
 */
export const viewPreferences = pgTable(
  "view_preferences",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    viewKey: text("view_key").notNull(),
    display: jsonb("display").$type<Record<string, unknown>>().notNull().default(emptyObject),
    /** The reader's last filter of the list, which its plain address brings back; null for the View's own. */
    filter: jsonb("filter").$type<Record<string, unknown>>(),
    insight: jsonb("insight").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("view_preferences", t);
    return [
      ...c.scoped(),
      unique("view_preferences_reader_list_unique").on(
        t.organizationId,
        t.actorId,
        t.projectId,
        t.viewKey,
      ),
      c.actor(t.actorId),
      c.check(
        "view_key",
        sql`${t.viewKey} ~ '^(view:[0-9a-f-]{36}|builtin:[a-z_-]{1,40}|records:[0-9a-f-]{36})$'`,
      ),
      c.index(t.projectId),
    ];
  },
);

/** What a pinned View is a tab of: a Process's page, or a Record's (a Party's). */
export const viewTabSources = ["process", "record"] as const;

/**
 * A shared View pinned as a tab on a Process's page or a Record's page (wave 6; docs/data-model.md,
 * Collaboration), in `position` order, as Linear's `Facet` pins a saved view on a team or project
 * page. One View is pinned at most once on a page. Soft; pinning takes what sharing a View takes,
 * and only a shared View is pinned: making it private or deleting it removes its tabs first.
 */
export const viewTabs = pgTable(
  "view_tabs",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    viewId: uuid("view_id").notNull(),
    source: text("source", { enum: viewTabSources }).notNull(),
    processId: uuid("process_id"),
    recordId: uuid("record_id"),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("view_tabs", t);
    return [
      ...c.scoped(),
      c.ref(t.viewId, (): Scoped => views),
      c.ref(t.processId, (): Scoped => processes),
      c.ref(t.recordId, (): Scoped => records),
      c.oneOf(t.source, viewTabSources),
      c.check(
        "page",
        sql`(${t.source} = 'process' and ${t.processId} is not null and ${t.recordId} is null) or (${t.source} = 'record' and ${t.recordId} is not null and ${t.processId} is null)`,
      ),
      uniqueIndex("view_tabs_view_process_unique")
        .on(t.viewId, t.processId)
        .where(sql`${t.processId} is not null`),
      uniqueIndex("view_tabs_view_record_unique")
        .on(t.viewId, t.recordId)
        .where(sql`${t.recordId} is not null`),
      c.index(t.processId),
      c.index(t.recordId),
      c.index(t.projectId),
    ];
  },
);

/**
 * A View a reader keeps in their sidebar's Favorites (wave 6; docs/data-model.md, Collaboration), in
 * `position` order, as Linear's `Favorite` keeps a view; the reader's alone, once per View, soft.
 */
export const viewFavorites = pgTable(
  "view_favorites",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    viewId: uuid("view_id").notNull(),
    position: integer("position").notNull().default(0),
    /** The folder the reader filed it in, by name, as Linear's favorite folders; null at the top. */
    folder: text("folder"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("view_favorites", t);
    return [
      ...c.scoped(),
      c.ref(t.viewId, (): Scoped => views),
      c.actor(t.actorId),
      unique("view_favorites_reader_view_unique").on(t.organizationId, t.actorId, t.viewId),
      c.check("folder", sql`${t.folder} is null or length(${t.folder}) between 1 and 60`),
      c.index(t.viewId),
      c.index(t.projectId),
    ];
  },
);

/**
 * A reader's subscription to a View (wave 6), as Linear's `NotificationSubscription` with
 * `issueAddedToView`: a Case that newly matches the View's filter, judged at the instant of the
 * change that made it match, reaches their Inbox as a `view_matched` notice, while they can read
 * it. Theirs alone, once per View, soft; the System Actor reads it to judge each change.
 */
export const viewSubscriptions = pgTable(
  "view_subscriptions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    viewId: uuid("view_id").notNull(),
    /** Also tell the reader when a matching Case's state changes (Linear's "issue status changed"). */
    statusChanges: boolean("status_changes").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("view_subscriptions", t);
    return [
      ...c.scoped(),
      c.ref(t.viewId, (): Scoped => views),
      c.actor(t.actorId),
      unique("view_subscriptions_reader_view_unique").on(t.organizationId, t.actorId, t.viewId),
      c.index(t.viewId),
      c.index(t.projectId),
    ];
  },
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
    /** The first time its page was opened, by a GET; a failure to open it by its deadline is reported. */
    openedAt: timestamptz("opened_at"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("magic_links", t);
    return [
      ...c.scoped(),
      c.sha256(t.tokenHash),
      c.actor(t.actorId),
      c.ref(t.assignmentId, (): Scoped => assignments),
      c.unique(t.tokenHash),
      c.index(t.assignmentId),
      c.index(t.actorId),
      // The hourly purge reads links by expiry (db A-4).
      c.index(t.expiresAt),
    ];
  },
);

export const notificationKinds = [
  "assigned",
  "reassigned",
  "returned",
  "overdue",
  "resent",
  "job_failed",
  "invited",
  "mentioned",
  "replied",
  "checks_ceiling_raised",
  "digest",
  "decided",
  "commented",
  "reminder",
  "due_soon",
  "meeting_invited",
  /** A Case newly matching a View the recipient subscribes to (wave 6). */
  "view_matched",
  /** An open requirement no one is able to act on, told to who manages assignments (wave 7). */
  "no_one_able",
  /** An export its requester asked for is ready to download (wave 7, SET-X6). */
  "export_ready",
  /** An import its importer applied in the background is done, or could not be (R2-S4). */
  "import_done",
  /** A reminder a Member set about a Case came due, in their Inbox alone (wave 7, IW-7). */
  "self_reminder",
  /** An outside participant's receipt for what they sent, and its acceptance (wave 7, outside O21). */
  "received",
  "accepted",
  /**
   * A delegate told that someone's decisions are theirs while that person is away, and that they
   * are back once it ends early (wave 7, daily walkthrough D-5).
   */
  "delegated",
  "delegation_ended",
] as const;
export const notificationDropReasons = [
  "closed",
  "not_eligible",
  "no_email",
  "case_ended",
  "comment_deleted",
  "not_mentioned",
  "read",
  "preference",
  "digested",
  /** An External Participant's notice where the deployment sends them no links (2). */
  "external_off",
  /** The mail provider refused it at once; a `delivery_failures` row records how. */
  "undeliverable",
  /**
   * A reminder or due-soon warning to an address whose mail bounced, was blocked, or was marked as
   * spam, until a notice is sent to it again (wave 5; `email_addresses`).
   */
  "address_suppressed",
  /**
   * An External Participant's ask whose Requirement asks for an access code none is set for yet:
   * no link is minted, and setting the code sends the ask again (wave 7).
   */
  "access_code_unset",
  /** A notice told in the Inbox alone, never by email: a reminder a Member set themselves (wave 7, IW-7). */
  "inbox_only",
  /**
   * Withdrawn before it was sent, by the Undo of what it told of: "Rowan Reviewer is back" when
   * Rowan's I'm back is undone within its window (wave 7, daily-work review B1). Not listed.
   */
  "withdrawn",
] as const;
/**
 * The kinds of notice about no Assignment: of an Organization, a Comment, a decision, a View, a
 * Meeting, a summary, or a delegation. Every other kind names the Assignment it asks about.
 */
export const unassignedNoticeKinds = [
  "job_failed",
  "invited",
  "mentioned",
  "replied",
  "checks_ceiling_raised",
  "digest",
  "decided",
  "commented",
  "view_matched",
  "meeting_invited",
  "no_one_able",
  "export_ready",
  "import_done",
  "self_reminder",
  "delegated",
  "delegation_ended",
] as const satisfies readonly (typeof notificationKinds)[number][];
/** The kinds of notice about a Comment or a decision on a Case, which always name the Case. */
const commentNoticeKinds = [
  "mentioned",
  "replied",
  "decided",
  "commented",
] as const satisfies readonly (typeof unassignedNoticeKinds)[number][];
/** How a Member hears of one kind of notice: by email at once, in the daily summary, or not at all. */
export const notificationModes = ["immediate", "daily", "off"] as const;
/** The kinds a Member may hold for the daily summary or turn off; every other kind is sent at once. */
export const heldNoticeKinds = [
  "mentioned",
  "replied",
  "decided",
  "commented",
  "checks_ceiling_raised",
  "view_matched",
] as const;

/**
 * How a Member hears of one kind of notice (docs/data-model.md, Collaboration): one row per Actor
 * and kind, its own alone, written when they change it; no row means the kind's default. Only
 * `mode` changes. Read by the System Actor, which records each notice and sends the summary.
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    kind: text("kind", { enum: heldNoticeKinds }).notNull(),
    mode: text("mode", { enum: notificationModes }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("notification_preferences", t);
    return [
      ...c.scoped(),
      c.unique(t.organizationId, t.actorId, t.kind),
      c.actor(t.actorId),
      c.oneOf(t.kind, heldNoticeKinds),
      c.oneOf(t.mode, notificationModes),
    ];
  },
);

/**
 * A record per notice, sent by a job through the email port (DECISIONS.md, notifications). The key
 * dedupes one notice per recipient per kind per Assignment, one per invitation, one per recipient
 * per kind per Comment, and one summary per recipient per day. A notice is sent or dropped once.
 * One the recipient hears of in the daily summary is held (`held`): no job sends it, and the
 * summary that tells of it drops it as `digested`.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for an invitation and for a job-failure notice about an Organization-level Document. */
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    assignmentId: uuid("assignment_id"),
    /** The recipient. */
    actorId: uuid("actor_id").notNull(),
    kind: text("kind", { enum: notificationKinds }).notNull(),
    key: text("key").notNull(),
    sendAfter: timestamptz("send_after").notNull(),
    sentAt: timestamptz("sent_at"),
    droppedAt: timestamptz("dropped_at"),
    dropReason: text("drop_reason", { enum: notificationDropReasons }),
    providerMessageId: text("provider_message_id"),
    /**
     * The message staged for sending, sealed through the KMS port, written in the transaction that
     * mints its link and cleared as the notice is sent or dropped (the transactional outbox).
     */
    sealedMessage: text("sealed_message"),
    /**
     * The subject it was sent with, kept so a later notice in its thread replies to it as
     * "Re: <subject>" even after the title or a fact changed (wave 7; docs/api-surface.md, Notices).
     */
    subject: text("subject"),
    /** Held for the recipient's daily summary when it was recorded; never changes. */
    held: boolean("held").notNull().default(false),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("notifications", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.assignmentId, (): Scoped => assignments),
      c.actor(t.actorId),
      c.oneOf(t.kind, notificationKinds),
      c.oneOf(t.dropReason, notificationDropReasons),
      c.check("key", sql`length(${t.key}) between 1 and 512`),
      c.check("delivery", sql`${t.sentAt} is null or ${t.droppedAt} is null`),
      c.check("drop", sql`(${t.droppedAt} is null) = (${t.dropReason} is null)`),
      c.check("provider", sql`${t.providerMessageId} is null or ${t.sentAt} is not null`),
      // The staged message is cleared as the notice is sent or dropped (db C-16).
      c.check(
        "sealed",
        sql`${t.sealedMessage} is null or (${t.sentAt} is null and ${t.droppedAt} is null)`,
      ),
      c.check(
        "subject",
        sql`(${c.within(t.kind, unassignedNoticeKinds)}) = (${t.assignmentId} is null)`,
      ),
      c.check("held", sql`not ${t.held} or ${c.within(t.kind, heldNoticeKinds)}`),
      c.check(
        "comment",
        sql`not ${c.within(t.kind, commentNoticeKinds)} or ${t.caseId} is not null`,
      ),
      c.check("case", sql`${t.assignmentId} is null or ${t.caseId} is not null`),
      c.unique(t.organizationId, t.key),
      c.index(t.assignmentId),
      c.index(t.actorId),
      c.index(t.caseId),
      // My work's "changed since the last look" reads the newest notice per reader and case (wave 7).
      c.index(t.actorId, t.caseId, t.createdAt),
      // The summary job reads the notices still held, by recipient.
      index("notifications_held_idx")
        .on(t.organizationId, t.actorId)
        .where(sql`${t.held} and ${t.sentAt} is null and ${t.droppedAt} is null`),
    ];
  },
);

/**
 * What a person has typed and not sent (wave 4; docs/data-model.md, Collaboration): a comment, a
 * reply, a decision's reason, or a Return's own asks, one row per person, case or Record, and
 * place, kept so it survives a reload and follows them to another device, as Slack keeps drafts.
 * Their own alone: no one else reads it, the System Actor included, and it is never part of the
 * record, an event others read, or an Audit package. Deleted when sent or cleared, and purged by the
 * worker 30 days after it last changed. Only `body` changes.
 */
export const unsentTexts = pgTable(
  "unsent_texts",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    /** Its case's or Record's Project, null for a Record of no Project; it says where, not whose. */
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    recordId: uuid("record_id"),
    /**
     * The Process whose intake form was being filled, before any case exists (wave 7, CP-5), or
     * whose next version is being edited (wave 7, AU-11).
     */
    processId: uuid("process_id"),
    /** The Form whose next version is being edited (wave 7, AU-11). */
    formId: uuid("form_id"),
    /** The Policy whose next version is being edited (wave 7, AU-11). */
    policyId: uuid("policy_id"),
    /** The Object whose New record is being filled, before any record exists (wave 7, OR-9). */
    objectId: uuid("object_id"),
    /**
     * `comment`, `reply:<comment id>`, `reason:<requirement id>`, or `asks:<requirement id>` on a
     * case or Record; `intake` on a Process, the form's values as JSON; `version` on a Process, a
     * Form, or a Policy, the editor's unsaved draft of its next version as JSON; `new` on an Object,
     * New record's values as JSON (wave 7, OR-9).
     */
    place: text("place").notNull(),
    /** What was typed; empty once sent or cleared, kept so a save older than the send is refused. */
    body: text("body").notNull(),
    /**
     * When the writer's device made this change, as Slack's `client_last_updated_ts`: a save older
     * than the row's is ignored, so one that lands late never brings back sent words.
     */
    clientAt: timestamptz("client_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("unsent_texts", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.recordId, (): Scoped => records),
      c.actor(t.actorId),
      c.ref(t.processId, (): Scoped => processes),
      c.ref(t.formId, (): Scoped => forms),
      c.ref(t.policyId, (): Scoped => policies),
      c.ref(t.objectId, (): Scoped => objects),
      c.check(
        "subject",
        sql`num_nonnulls(${t.caseId}, ${t.recordId}, ${t.processId}, ${t.formId}, ${t.policyId}, ${t.objectId}) = 1`,
      ),
      c.check(
        "place",
        sql`((${t.caseId} is not null or ${t.recordId} is not null) and ${t.place} ~ '^(comment|reply:[0-9a-f-]{36}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$') or (${t.processId} is not null and ${t.place} in ('intake', 'version')) or ((${t.formId} is not null or ${t.policyId} is not null) and ${t.place} = 'version') or (${t.objectId} is not null and ${t.place} = 'new')`,
      ),
      // A definition's draft is JSON, so it may be longer than words typed.
      c.check(
        "body",
        sql`length(${t.body}) between 0 and 20000 or (${t.place} = 'version' and length(${t.body}) <= 200000)`,
      ),
      unique("unsent_texts_place_unique")
        .on(
          t.organizationId,
          t.actorId,
          t.caseId,
          t.recordId,
          t.processId,
          t.formId,
          t.policyId,
          t.objectId,
          t.place,
        )
        .nullsNotDistinct(),
      index("unsent_texts_updated_at_idx").on(t.updatedAt),
    ];
  },
);

/**
 * How a notice failed to reach its person, as DocuSign names its failures: the provider's report of
 * a bounce, a block, or a spam complaint, or an emailed link not opened before it expired
 * (docs/data-model.md, Collaboration; docs/api-surface.md, Notices). Append-only: one row per
 * notice and failure, and one `unopened` per Assignment and person. Read as the Case is read.
 * `raised_requirement_id` names the acknowledgement raised for it, if one was; `said` keeps the
 * provider's words for the audit, never shown to a person.
 */
export const deliveryFailureKinds = ["bounced", "blocked", "complained", "unopened"] as const;
export const deliveryFailures = pgTable(
  "delivery_failures",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    assignmentId: uuid("assignment_id").notNull(),
    /** The notice that failed; null for `unopened`, which a link answers for. */
    notificationId: uuid("notification_id"),
    /** The link not opened, for `unopened`; not referenced, since links are purged once expired. */
    magicLinkId: uuid("magic_link_id"),
    /** The person the notice was for. */
    actorId: uuid("actor_id").notNull(),
    failure: text("failure", { enum: deliveryFailureKinds }).notNull(),
    /**
     * Whether the address itself will not take mail (a hard bounce, a suppressed address, a
     * complaint), as SES's suppression list judges it; false for a soft bounce, a refusal of this
     * message's content, and `unopened` (wave 5 fix phase).
     */
    permanent: boolean("permanent").notNull(),
    raisedRequirementId: text("raised_requirement_id"),
    said: text("said").notNull().default(""),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("delivery_failures", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.assignmentId, (): Scoped => assignments),
      c.ref(t.notificationId, (): Scoped => notifications),
      c.actor(t.actorId),
      c.oneOf(t.failure, deliveryFailureKinds),
      c.check("subject", sql`(${t.failure} = 'unopened') = (${t.notificationId} is null)`),
      c.check("said", sql`length(${t.said}) <= 500`),
      // A link left unopened says nothing of the address (db D-10).
      c.check("unopened", sql`${t.failure} <> 'unopened' or not ${t.permanent}`),
      c.index(t.caseId),
      uniqueIndex("delivery_failures_notification_unique")
        .on(t.notificationId, t.failure)
        .where(sql`${t.notificationId} is not null`),
      uniqueIndex("delivery_failures_unopened_unique")
        .on(t.assignmentId, t.actorId)
        .where(sql`${t.failure} = 'unopened'`),
    ];
  },
);

/**
 * The access code an External Participant enters before their emailed page shows a Requirement that
 * asks for one (wave 7; docs/data-model.md, Collaboration; docs/security.md, the access code), one
 * current row per Case and participant, set by the person who started the case or whoever manages
 * the Project's assignments and given another way: only its scrypt hash with its own salt is kept.
 * Each wrong try counts under the row's lock and the fifth locks it; a new code replaces the row,
 * so a proof of the old one opens nothing. Read as its Case.
 */
export const accessCodes = pgTable(
  "access_codes",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    /** The External Participant who enters it. */
    actorId: uuid("actor_id").notNull(),
    /** `scrypt$<salt>$<hash>`, base64url; never the code. */
    codeHash: text("code_hash").notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedAt: timestamptz("locked_at"),
    replacedAt: timestamptz("replaced_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("access_codes", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.actor(t.actorId),
      c.check("attempts", sql`${t.failedAttempts} >= 0`),
      c.index(t.caseId),
      uniqueIndex("access_codes_current_unique")
        .on(t.caseId, t.actorId)
        .where(sql`${t.replacedAt} is null`),
    ];
  },
);

/**
 * Mail to one address that failed, kept per address as Linear and Slack mark a bouncing address
 * (wave 5; docs/data-model.md, Collaboration; docs/api-surface.md, Notices): the last failure the
 * provider reported, its notice, and when, never weakened from a complaint by a later bounce. While
 * it stands, reminders and due-soon warnings to the address are dropped (`address_suppressed`);
 * sending a notice again clears it, and a corrected address starts with none. Read by the
 * Organization's Members, who list its addresses already; written by the System from reports and
 * cleared by whoever sends again. `address` is lower-case.
 */
export const emailAddressStates = ["bounced", "blocked", "complained"] as const;
export const emailAddresses = pgTable(
  "email_addresses",
  {
    id: id(),
    organizationId: organizationId(),
    address: text("address").notNull(),
    state: text("state", { enum: emailAddressStates }).notNull(),
    /** When the provider said the last failure happened. */
    failedAt: timestamptz("failed_at").notNull(),
    /**
     * Whether the standing failure is the address's for good (`delivery_failures.permanent`); a
     * soft one is counted in `transient_failures`, and reminders stop only after the third
     * (wave 5 fix phase).
     */
    permanent: boolean("permanent").notNull(),
    transientFailures: integer("transient_failures").notNull().default(0),
    /** The notice whose failure set it. */
    notificationId: uuid("notification_id"),
    clearedAt: timestamptz("cleared_at"),
    clearedByActorId: uuid("cleared_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("email_addresses", t);
    return [
      ...c.scoped(),
      c.ref(t.notificationId, (): Scoped => notifications),
      c.actor(t.clearedByActorId, "cleared_by_actor_id"),
      c.oneOf(t.state, emailAddressStates),
      c.check("address", sql`${t.address} = lower(${t.address}) and length(${t.address}) <= 320`),
      c.check("transient", sql`${t.transientFailures} >= 0`),
      c.check("cleared", sql`(${t.clearedAt} is null) = (${t.clearedByActorId} is null)`),
      unique("email_addresses_address_unique").on(t.organizationId, t.address),
    ];
  },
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
    tokenHash: text("token_hash").notNull(),
    /** The provider's ID token, encrypted through the KMS port; null when the provider issued none. */
    idTokenEncrypted: text("id_token_encrypted"),
    /**
     * How the person signed in, as the provider's ID token said: its `amr` methods, its `acr`
     * class, and its `auth_time` (wave 5; docs/security.md, Identification at decision). Each null
     * when the provider sent none.
     */
    signInMethods: text("sign_in_methods").array(),
    signInContextClass: text("sign_in_context_class"),
    signedInAt: timestamptz("signed_in_at"),
    lastSeenAt: timestamptz("last_seen_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("sessions", t);
    return [
      ...c.scoped(),
      c.sha256(t.tokenHash),
      c.actor(t.actorId),
      c.unique(t.tokenHash),
      c.index(t.actorId),
      c.index(t.expiresAt),
    ];
  },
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
    /** The person the act was done to, where there is one (wave 7, SA-3). */
    affectedActorId: uuid("affected_actor_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default(emptyObject),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("audit_events", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.actor(t.affectedActorId, "affected"),
      c.index(t.organizationId, t.occurredAt),
      // Who acted, and on whom, for the audit log's filters (wave 7, SA-3).
      c.index(t.organizationId, t.actorId, t.occurredAt),
      c.index(t.affectedActorId),
      // A member's sign-ins, for when they joined and were last seen (wave 7, SA-2).
      index("audit_events_sign_ins_idx")
        .on(t.actorId, t.occurredAt)
        .where(sql`${t.kind} = 'sign_in.succeeded'`),
      // The Organization's sign-ins of the last 30 days, counted for its settings (runtime R2-16).
      index("audit_events_organization_sign_ins_idx")
        .on(t.organizationId, t.occurredAt)
        .where(sql`${t.kind} = 'sign_in.succeeded'`),
      // A member's invitations, for when they were last invited (wave 7, SA-2).
      index("audit_events_invitations_idx")
        .on(t.subjectId, t.occurredAt)
        .where(sql`${t.kind} = 'member.invited'`),
    ];
  },
);

/**
 * The Organization's change feed (ADR 0011): ordered by `sequence`, read under row-level security,
 * naming the rows each change touched. The history tables stay the record; this is how a client
 * learns what to read again.
 */
export const events = pgTable(
  "events",
  {
    id: id(),
    organizationId: organizationId(),
    /**
     * The order the stream delivers in: assigned on insert under the Organization's events lock,
     * held until commit, so it rises in commit order within an Organization.
     */
    sequence: bigint("sequence", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    /** The subject's Project; null for an Organization-level subject. */
    projectId: uuid("project_id"),
    type: text("type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    caseId: uuid("case_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("events", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      // An event about a Case, one of its Assignments, or its Evidence names the Case.
      c.check(
        "case",
        sql`split_part(${t.type}, '.', 1) not in ('case', 'assignment', 'evidence') or ${t.caseId} is not null`,
      ),
      c.index(t.organizationId, t.sequence),
      // A Project's newest event, and the Organization's own, for an insight's key (insights).
      c.index(t.organizationId, t.projectId, t.sequence),
      c.index(t.caseId),
    ];
  },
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
    /**
     * Unique per Organization while the job is not completed; a job of a kind whose key merges only
     * waiting work loses its key when a newer one is queued behind it as it runs.
     */
    key: text("key"),
    runAt: timestamptz("run_at").notNull(),
    /** Claimed lowest first among due jobs, then by `run_at`: 0 for work a person waits on, 1 for background repair. */
    priority: smallint("priority").notNull().default(0),
    lockedAt: timestamptz("locked_at"),
    lockedBy: text("locked_by"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    completedAt: timestamptz("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("jobs", t);
    return [
      ...c.scoped(),
      c.check("key", sql`${t.key} is null or length(${t.key}) between 1 and 512`),
      index("jobs_run_at_idx")
        .on(t.runAt)
        .where(sql`${t.completedAt} is null and ${t.lockedAt} is null`),
      index("jobs_locked_at_idx")
        .on(t.lockedAt)
        .where(sql`${t.completedAt} is null and ${t.lockedAt} is not null`),
      uniqueIndex("jobs_organization_id_key_pending_unique")
        .on(t.organizationId, t.key)
        .where(sql`${t.completedAt} is null and ${t.key} is not null`),
    ];
  },
);

export const idempotencyStates = ["in_flight", "completed"] as const;

/**
 * Stored responses for writes that carry an `Idempotency-Key` (docs/api-surface.md): the first
 * request's status and body are replayed to a repeat with the same request hash. A row is written
 * in flight before the effect and completed in the effect's transaction.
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
    response: jsonb("response"),
    /**
     * The change-feed position a success answered in `meta.sync_id` (ADR 0011), replayed with it;
     * null on a stored refusal, which carries no meta.
     */
    syncId: bigint("sync_id", { mode: "number" }),
    startedAt: timestamptz("started_at").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("idempotency_keys", t);
    return [
      ...c.scoped(),
      c.sha256(t.requestHash),
      c.actor(t.actorId),
      c.oneOf(t.state, idempotencyStates),
      c.check("key", sql`length(${t.key}) between 1 and 255`),
      c.check(
        "completed",
        sql`(${t.state} = 'completed') = (${t.status} is not null and ${t.response} is not null)`,
      ),
      c.unique(t.organizationId, t.actorId, t.key),
      c.index(t.expiresAt),
    ];
  },
);
