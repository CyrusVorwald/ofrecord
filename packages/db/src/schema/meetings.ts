import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (meetings.ts). */
export const meetingSources = ["ofrecord", "teams", "upload"] as const;
export const platformStates = [
  "waiting",
  "fetched",
  "blocked_by_policy",
  "not_transcribed",
] as const;
export const captureStates = ["scheduled", "starting", "capturing", "paused", "ended"] as const;
export const attendeeKinds = ["member", "external_participant", "outside"] as const;
export const consentEventKinds = [
  "notice_sent",
  "gate_answered",
  "notice_spoken",
  "notice_repeated",
  "acknowledged",
  "notified_by_announcement",
  "paused",
  "resumed",
  "stopped",
  "objected",
  "speaker_excluded",
  "redacted",
] as const;
export const speakerSources = ["channel", "platform", "confirmed"] as const;

/**
 * A meeting about a Case (ADR 0018, section 1; docs/data-model.md, The workspace and meetings):
 * its time, its transcript source, and its capture's state, soft data that decides nothing. Read by
 * the Members who read every Case `meeting_cases` names. `capture_actor_id` is the person whose
 * capture runs, set when the gate is answered; `capture_settings` the Organization's and Process's
 * meeting settings in force then.
 */
export const meetings = pgTable(
  "meetings",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    title: text("title").notNull(),
    startsAt: timestamptz("starts_at").notNull(),
    endsAt: timestamptz("ends_at"),
    source: text("source", { enum: meetingSources }).notNull(),
    platformMeeting: jsonb("platform_meeting"),
    platformState: text("platform_state", { enum: platformStates }),
    captureState: text("capture_state", { enum: captureStates }).notNull().default("scheduled"),
    captureSettings: jsonb("capture_settings"),
    captureActorId: uuid("capture_actor_id"),
    /** Since when audio has arrived with nothing transcribed; null while transcription keeps up. */
    captureDegradedAt: timestamptz("capture_degraded_at"),
    minutesSentAt: timestamptz("minutes_sent_at"),
    archivedAt: timestamptz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("meetings", t);
    return [
      ...c.scoped(),
      c.actor(t.captureActorId, "capture_actor_id"),
      c.oneOf(t.source, meetingSources),
      c.oneOf(t.platformState, platformStates),
      c.oneOf(t.captureState, captureStates),
      c.check("title_length", sql`length(${t.title}) between 1 and 200`),
      c.check("ends", sql`${t.endsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
      c.check("capture", sql`${t.captureState} = 'scheduled' or ${t.captureActorId} is not null`),
      c.index(t.projectId, t.startsAt),
    ];
  },
);

const meetingsTable = (): Scoped => meetings;

/** The Cases a Meeting is about: one now, several with committee mode; insert-only. */
export const meetingCases = pgTable(
  "meeting_cases",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    caseId: uuid("case_id").notNull(),
    position: smallint("position").notNull().default(0),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("meeting_cases", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.ref(t.caseId, (): Scoped => cases),
      c.unique(t.meetingId, t.caseId),
      c.index(t.caseId),
    ];
  },
);

/**
 * Who a Meeting is with: a Member, an External Participant, or someone OfRecord does not know, by
 * name and address. Only whether and when they attended change.
 */
export const meetingAttendees = pgTable(
  "meeting_attendees",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    actorId: uuid("actor_id"),
    name: text("name").notNull(),
    email: text("email"),
    platformIdentity: text("platform_identity"),
    kind: text("kind", { enum: attendeeKinds }).notNull(),
    attended: boolean("attended").notNull().default(false),
    joinedAt: timestamptz("joined_at"),
    leftAt: timestamptz("left_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("meeting_attendees", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.actor(t.actorId),
      c.oneOf(t.kind, attendeeKinds),
      c.check("known", sql`(${t.kind} = 'outside') = (${t.actorId} is null)`),
      c.check("name_length", sql`length(${t.name}) between 1 and 200`),
      c.index(t.meetingId),
    ];
  },
);

/**
 * Each layer of notice and consent as it happened (ADR 0018, section 6), append-only, beside its
 * audit entry, printed with the Meeting in the Audit package. `rule_ids` are the capture rules that
 * asked, each with its version; `segment_id` where a spoken notice landed.
 */
export const meetingConsentEvents = pgTable(
  "meeting_consent_events",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    kind: text("kind", { enum: consentEventKinds }).notNull(),
    attendeeId: uuid("attendee_id"),
    actorId: uuid("actor_id").notNull(),
    ruleIds: jsonb("rule_ids").notNull().default(sql`'[]'::jsonb`),
    segmentId: uuid("segment_id"),
    detail: jsonb("detail").notNull().default(sql`'{}'::jsonb`),
    occurredAt: timestamptz("occurred_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("meeting_consent_events", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.ref(t.attendeeId, (): Scoped => meetingAttendees),
      c.actor(t.actorId),
      c.oneOf(t.kind, consentEventKinds),
      c.index(t.meetingId, t.occurredAt),
    ];
  },
);

/**
 * A Meeting's transcript, one row per final segment, from any source (ADR 0018, section 2).
 * Interim text is never stored. `sequence` orders the transcript; `channel` is the capture channel
 * it was heard on (0 the capturing person's microphone, 1 the rest), null for a platform's; one
 * segment per channel and start, so a replay after a dropped connection cannot store one twice.
 * Insert-only for the application role: a redaction and disposal are the owner's functions.
 */
export const transcriptSegments = pgTable(
  "transcript_segments",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    sequence: integer("sequence").notNull(),
    startsMs: integer("starts_ms").notNull(),
    endsMs: integer("ends_ms").notNull(),
    text: text("text").notNull(),
    channel: smallint("channel"),
    speakerLabel: text("speaker_label"),
    speakerSource: text("speaker_source", { enum: speakerSources }).notNull(),
    speakerActorId: uuid("speaker_actor_id"),
    adapter: text("adapter").notNull(),
    modelName: text("model_name").notNull(),
    modelVersion: text("model_version").notNull(),
    redactedAt: timestamptz("redacted_at"),
    /**
     * The attendee left out of the transcript whom this segment was heard from: the row is a gap
     * marker, its time kept and no text or speaker name (ADR 0018, section 6, layer 6).
     */
    excludedAttendeeId: uuid("excluded_attendee_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("transcript_segments", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.actor(t.speakerActorId, "speaker_actor_id"),
      c.oneOf(t.speakerSource, speakerSources),
      c.check("times", sql`${t.startsMs} >= 0 and ${t.endsMs} >= ${t.startsMs}`),
      c.check("text_length", sql`length(${t.text}) <= 10000`),
      c.check("channel", sql`${t.channel} is null or ${t.channel} in (0, 1)`),
      c.ref(t.excludedAttendeeId, (): Scoped => meetingAttendees, { name: "excluded_attendee_id" }),
      c.check(
        "excluded",
        sql`${t.excludedAttendeeId} is null or (${t.text} = '' and ${t.speakerLabel} is null and ${t.speakerActorId} is null)`,
      ),
      c.unique(t.meetingId, t.sequence),
      c.unique(t.meetingId, t.channel, t.startsMs),
    ];
  },
);

/** The calendars a person may connect, and the platforms a transcript is fetched from (slice C). */
export const calendarProviders = ["microsoft", "google"] as const;
export const meetingPlatforms = ["teams"] as const;

/**
 * Your notes (ADR 0018, section 4): one person's notepad for one Meeting, private to the writer, not
 * an administrator, not the System. `content` is the editor's document; `client_at` the instant the
 * writer's device saved it, so an older save that arrives late is ignored (Granola queues a note's
 * saves one at a time). `added_document_version_id` is set once, when the writer adds them to the
 * Case; `deleted_at` once, refused under a hold (slice F).
 */
export const personalNotes = pgTable(
  "personal_notes",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    content: jsonb("content").notNull(),
    clientAt: timestamptz("client_at").notNull(),
    addedDocumentVersionId: uuid("added_document_version_id"),
    deletedAt: timestamptz("deleted_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("personal_notes", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.check("owner", sql`${t.ownerActorId} = ${t.createdByActorId}`),
      c.check("size", sql`length(${t.content}::text) <= 500000`),
      c.unique(t.meetingId, t.ownerActorId),
    ];
  },
);

/**
 * A platform's own AI summary of a Meeting, such as Microsoft 365 Copilot's (ADR 0018, section 2):
 * kept apart from the transcript and from OfRecord's notes, labelled with its vendor and product,
 * never read as OfRecord's. `content` is the platform's notes and action items as fetched;
 * `content_hash` the SHA-256 of their JSON; append-only, a newer fetch a new row.
 */
export const platformSummaries = pgTable(
  "platform_summaries",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    meetingId: uuid("meeting_id").notNull(),
    platform: text("platform", { enum: meetingPlatforms }).notNull(),
    product: text("product").notNull(),
    sourceId: text("source_id").notNull(),
    content: jsonb("content").notNull(),
    contentHash: text("content_hash").notNull(),
    fetchedAt: timestamptz("fetched_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("platform_summaries", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.oneOf(t.platform, meetingPlatforms),
      c.unique(t.meetingId, t.sourceId, t.contentHash),
    ];
  },
);

/**
 * A person's own calendar, read only, by their choice (ADR 0018, section 9): the provider, the
 * account it is, the refresh token sealed through the KMS port, and the scopes granted. Read by its
 * owner alone. `state_nonce` is the nonce of the connect that made it, so a callback works once.
 * One live row per person and provider; disconnecting clears the token and keeps the row.
 */
export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    provider: text("provider", { enum: calendarProviders }).notNull(),
    account: text("account").notNull(),
    tokenSealed: text("token_sealed"),
    scopes: text("scopes").array().notNull(),
    stateNonce: text("state_nonce").notNull(),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("calendar_connections", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.oneOf(t.provider, calendarProviders),
      c.check("owner", sql`${t.actorId} = ${t.createdByActorId}`),
      c.check("token", sql`(${t.revokedAt} is null) = (${t.tokenSealed} is not null)`),
      c.check("account_length", sql`length(${t.account}) between 1 and 320`),
      c.unique(t.stateNonce),
      uniqueIndex("calendar_connections_live_unique")
        .on(t.organizationId, t.actorId, t.provider)
        .where(sql`${t.revokedAt} is null`),
    ];
  },
);

/**
 * A Graph change notification subscription for a Teams Meeting's transcripts (SaaS only; ADR 0018,
 * section 2): its id at Microsoft, the resource, when it ends and was last renewed, and the
 * SHA-256 of the `clientState` secret every notification must carry. Written by the System.
 */
export const platformSubscriptions = pgTable(
  "platform_subscriptions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    platform: text("platform", { enum: meetingPlatforms }).notNull(),
    meetingId: uuid("meeting_id").notNull(),
    subscriptionId: text("subscription_id").notNull(),
    resource: text("resource").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    renewedAt: timestamptz("renewed_at"),
    clientStateHash: text("client_state_hash").notNull(),
    endedAt: timestamptz("ended_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("platform_subscriptions", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, meetingsTable),
      c.oneOf(t.platform, meetingPlatforms),
      c.unique(t.platform, t.subscriptionId),
      c.index(t.meetingId),
    ];
  },
);
