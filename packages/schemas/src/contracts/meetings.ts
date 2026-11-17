import { z } from "zod";
import { boundedRecord } from "../bounded.ts";
import { calendarProviders } from "../context.ts";
import { ModelStamp } from "../history.ts";
import { answeredInstant, emailAddress, instant, named, rowId } from "../inputs.ts";
import { VALUES_MAX } from "../limits.ts";
import {
  attendeeKinds,
  captureStates,
  consentEventKinds,
  meetingAcknowledgements,
  meetingAiSettings,
  meetingCaptureSettings,
  meetingSources,
  platformStates,
  speakerSources,
} from "../lists.ts";
import { CaptureRuleRef, captureRuleActions } from "../meetings.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/**
 * Meetings, their capture, and its consent (wave 6; ADR 0018; docs/api-surface.md, Workspace and
 * meetings). A Meeting is soft data about one Case: nothing here decides, and none of it needs the
 * Case lock. Starting capture is never optimistic: the capture socket's token is given only once
 * the server has recorded the consent gate's answer. Only a person's own session on OfRecord's
 * pages starts, pauses, resumes, or stops a capture, or records consent (ADR 0018, section 11).
 */
const meetingPath = "/projects/{project_id}/meetings/{meeting_id}";
const inMeeting = { project_id: rowId, meeting_id: rowId };

const Attendee = z
  .object({
    id: z.string(),
    actor_id: z.string().nullable(),
    name: z.string(),
    email: z.string().nullable(),
    kind: z.enum(attendeeKinds),
    attended: z.boolean(),
  })
  .meta({ id: "MeetingAttendee" });

const ConsentEvent = z
  .object({
    id: z.string(),
    kind: z.enum(consentEventKinds),
    attendee_id: z.string().nullable(),
    actor_id: z.string(),
    /** The capture rules that asked, each with the version that asked. */
    rule_ids: z.array(CaptureRuleRef),
    /** Where a spoken notice landed in the transcript. */
    segment_id: z.string().nullable(),
    detail: z.record(z.string(), z.unknown()),
    occurred_at: answeredInstant,
  })
  .meta({ id: "MeetingConsentEvent" });

/** The meeting settings in force: the Organization's, lowered by the Process's. */
const MeetingSettingsInForce = z
  .object({
    capture: z.enum(meetingCaptureSettings),
    ai: z.enum(meetingAiSettings),
    acknowledgement: z.enum(meetingAcknowledgements),
    notice_text: z.string(),
  })
  .meta({ id: "MeetingSettingsInForce" });

const Meeting = z
  .object({
    id: z.string(),
    project_id: z.string(),
    title: z.string(),
    starts_at: answeredInstant,
    ends_at: answeredInstant.nullable(),
    source: z.enum(meetingSources),
    /**
     * Where a platform's transcript stands: waiting for it, fetched, blocked by the tenant's policy,
     * or not made; null unless a platform is the source (wave 6, slice C).
     */
    platform_state: z.enum(platformStates).nullable(),
    capture_state: z.enum(captureStates),
    capture_actor_id: z.string().nullable(),
    /** Since when audio has arrived with nothing transcribed; null while transcription keeps up. */
    capture_degraded_since: answeredInstant.nullable(),
    case_ids: z.array(z.string()),
    attendees: z.array(Attendee),
    consent_events: z.array(ConsentEvent),
    settings: MeetingSettingsInForce,
    /** Why capture cannot start here, in the product's words; null when it can be asked for. */
    capture_unavailable: z.string().nullable(),
  })
  .meta({ id: "Meeting" });

const TranscriptSegment = z
  .object({
    id: z.string(),
    sequence: z.int(),
    starts_ms: z.int(),
    ends_ms: z.int(),
    text: z.string(),
    /** 0 the capturing person's microphone, 1 the rest of the meeting; null for a platform's. */
    channel: z.int().nullable(),
    speaker_label: z.string().nullable(),
    speaker_source: z.enum(speakerSources),
    speaker_actor_id: z.string().nullable(),
    /** Which transcription adapter and model wrote it. */
    model: ModelStamp,
    redacted: z.boolean(),
    /** A gap marker for an attendee left out of the transcript: its time, no text, no speaker. */
    excluded: z.boolean(),
  })
  .meta({ id: "TranscriptSegment" });

/**
 * What asking to capture answers: the gate's question when a rule asks one, or the capture's
 * starting place: a token good for one connection to the capture socket within its expiry.
 */
const CaptureStart = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("ask"),
      /** `confirm`, or `override`, which asks the person to state that everyone consented. */
      action: z.enum(captureRuleActions),
      rules: z.array(CaptureRuleRef),
      /** What the rules found, one sentence each. */
      findings: z.array(z.string()),
    }),
    z.object({
      status: z.literal("starting"),
      token: z.string(),
      expires_at: answeredInstant,
      /** The socket's path under the API's origin. */
      socket: z.string(),
      /** What the capturing person says first, which lands in the transcript. */
      notice_text: z.string(),
      /** Whether the socket takes audio frames or a device's final text. */
      takes: z.enum(["audio", "text"]),
    }),
  ])
  .meta({ id: "CaptureStart" });

const AttendeeInput = z.union([
  z.strictObject({ actor_id: rowId }),
  z.strictObject({ name: named(), email: emailAddress.optional() }),
]);

export const createMeeting = contract({
  name: "create-meeting",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  status: 201,
  path: "/projects/{project_id}/meetings",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    title: named("title"),
    starts_at: instant,
    ends_at: instant.optional(),
    /** Who else is invited; the caller is always an attendee. */
    attendees: z.array(AttendeeInput).max(100).optional(),
    /**
     * Whether the members invited are sent the invitation with the notice line (ADR 0018, section
     * 6, layer 1); true when absent.
     */
    send_invitation: z.boolean().optional(),
  }),
  output: Meeting,
  permissions: ["project.write"],
  confirmation: "Add the meeting {title} to this case.",
  errors: ["project-archived"],
  description:
    "Adds a meeting about one case the caller can read, with its time and who is invited, the caller among them. Its transcript is OfRecord's own capture. Each member invited is sent the invitation, which carries the notice that the meeting may be transcribed and how to object, recorded as the meeting's first consent event; people outside the organization are listed for the caller to tell. Nothing on the case changes.",
});

export const getMeeting = contract({
  name: "get-meeting",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: meetingPath,
  input: z.strictObject(inMeeting),
  output: Meeting,
  permissions: ["project.read"],
  description:
    "A meeting the caller reads with every case it is about: its time, attendees, capture state, the meeting settings in force, whether capture is available, and every consent event in order.",
});

export const listTranscriptSegments = contract({
  name: "list-transcript-segments",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${meetingPath}/segments`,
  input: z.strictObject({ ...inMeeting, ...pageInput }),
  output: page(TranscriptSegment),
  permissions: ["project.read"],
  description:
    "A meeting's transcript in order, a page at a time, for the members who attended it: each final segment with its time, speaker, how the speaker is known, and the model that wrote it. Interim text is never kept.",
});

const capture = {
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  input: z.strictObject({
    ...inMeeting,
    /** The person's answer to the gate's question, after reading it. */
    confirmed: z.boolean().optional(),
  }),
  output: CaptureStart,
  permissions: ["project.write"],
  ownPagesOnly: true,
  errors: [
    "project-archived",
    "capture-blocked",
    "capture-off",
    "capture-unavailable",
    "capture-not-running",
    "capture-running",
    "not-attendee",
  ],
} as const;

export const startCapture = contract({
  ...capture,
  name: "start-capture",
  path: `${meetingPath}/start-capture`,
  confirmation: "Start capturing this meeting.",
  description:
    "Asks to capture a meeting the caller attends. The organization's and the process's capture rules are checked first: a block refuses, and a confirm or an override answers with its question until the caller confirms. Then the answer is recorded and the capture socket's token is given. Called again by the person capturing, it gives a new token to reconnect.",
});

export const resumeCapture = contract({
  ...capture,
  name: "resume-capture",
  path: `${meetingPath}/resume-capture`,
  confirmation: "Resume capturing this meeting.",
  description:
    "Resumes a paused capture, for the person capturing it. The capture rules are asked again, as on start, and everyone is told it is back on by the notice repeated.",
});

const change = {
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  input: z.strictObject(inMeeting),
  output: Meeting,
  permissions: ["project.write"],
  ownPagesOnly: true,
  idempotent: true,
  archived: "allowed",
  errors: ["capture-not-running", "not-attendee"],
} as const;

export const pauseCapture = contract({
  ...change,
  name: "pause-capture",
  path: `${meetingPath}/pause-capture`,
  confirmation: "Pause capturing this meeting.",
  description:
    "Pauses a capture at once, for any member who attends the meeting. Nothing is transcribed until the person capturing resumes it.",
});

export const stopCapture = contract({
  ...change,
  name: "stop-capture",
  path: `${meetingPath}/stop-capture`,
  confirmation: "Stop capturing this meeting.",
  description:
    "Stops a capture for good, for any member who attends the meeting. The last segments are written and the meeting ends.",
});

export const redactTranscriptSegment = contract({
  name: "redact-transcript-segment",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${meetingPath}/segments/{segment_id}/redact`,
  input: z.strictObject({ ...inMeeting, segment_id: rowId }),
  output: TranscriptSegment,
  permissions: ["project.write"],
  ownPagesOnly: true,
  archived: "allowed",
  errors: ["transcript-held"],
  confirmation: "Remove these words from the transcript.",
  description:
    "Removes one line's words from a meeting's transcript, for a member who attended the meeting or captured it: the line keeps its time and speaker and reads as removed, and the record keeps a hash of the words in their place. A legal hold that covers the transcript refuses it.",
});

export const recordConsent = contract({
  name: "record-consent",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${meetingPath}/consent`,
  input: z.strictObject({
    ...inMeeting,
    kind: z
      .enum(consentEventKinds)
      .extract([
        "notice_spoken",
        "notice_repeated",
        "acknowledged",
        "notified_by_announcement",
        "objected",
        "speaker_excluded",
      ]),
    /** The attendee it is about: one notified by the announcement, one who objected, or one left out. */
    attendee_id: rowId.optional(),
    /** Where the spoken notice landed in the transcript. */
    segment_id: rowId.optional(),
  }),
  output: Meeting,
  permissions: ["project.write"],
  ownPagesOnly: true,
  archived: "allowed",
  errors: ["capture-not-running", "not-attendee", "transcript-held"],
  confirmation: "Record this in the meeting's consent.",
  description:
    "Records one layer of notice or consent: the spoken notice at the start or repeated for someone late, a member's own acknowledgement, an attendee notified by the announcement, an objection, which pauses capture, or a speaker left out, whose words already in the transcript are removed, which a legal hold over it refuses. The first spoken notice turns a starting capture to capturing.",
});

// ---------------------------------------------------------------------------------------------
// Slice C: the case's meetings, a platform's meeting, an uploaded transcript, Your notes, a
// platform's own summary, and a person's calendar.

const inCase = { project_id: rowId, case_id: rowId };

/** A meeting as the case's list shows it. */
const MeetingRow = Meeting.pick({
  id: true,
  title: true,
  starts_at: true,
  ends_at: true,
  source: true,
  platform_state: true,
  capture_state: true,
})
  .extend({
    attendees: z.int(),
    /** Whether the reader may read a transcript of it, and one is there. */
    has_transcript: z.boolean(),
    /** Who added it or linked it. */
    created_by_actor_id: z.string(),
  })
  .meta({ id: "MeetingRow" });

export const listMeetings = contract({
  name: "list-meetings",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/meetings",
  input: z.strictObject({ ...inCase, ...pageInput }),
  output: page(MeetingRow),
  permissions: ["project.read"],
  description:
    "A case's meetings the caller reads, upcoming first by start and then the past, newest first: each its time, title, transcript source, where a platform's transcript stands, and whether the caller may read a transcript of it.",
});

export const listProjectMeetings = contract({
  name: "list-project-meetings",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/meetings",
  input: z.strictObject({
    project_id: rowId,
    /** Words every one of which the title holds, any case. */
    q: z.string().max(200).optional(),
    ...pageInput,
  }),
  output: page(MeetingRow),
  permissions: ["project.read"],
  description:
    "A project's meetings the caller reads, newest first, those whose title holds every word given: what a records officer chooses from to hold one meeting alone.",
});

export const linkMeeting = contract({
  name: "link-meeting",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  status: 201,
  path: "/projects/{project_id}/cases/{case_id}/meetings/link",
  input: z.strictObject({
    ...inCase,
    /** The meeting's Teams join link, as its invitation carries it. */
    join_url: z.string().trim().min(1).max(2000),
  }),
  output: Meeting,
  permissions: ["project.write"],
  confirmation: "Link this Teams meeting to the case.",
  errors: [
    "project-archived",
    "platform-unavailable",
    "teams-other-tenant",
    "teams-meeting-not-found",
    "teams-not-consented",
    "teams-blocked-by-policy",
    "context-account-needed",
  ],
  description:
    "Links a Microsoft Teams meeting to a case by its join link: the meeting's title, time, and who was invited come from Teams, the members among them its attendees, and its transcript is fetched from Teams once the meeting ends. Only a meeting in the organization's own Microsoft tenant may be linked, and only by its organizer or someone invited, checked against the Microsoft account they connected. A link already on the case answers that meeting.",
});

/** The largest transcript file `upload-transcript` takes, in bytes of UTF-8. */
const TRANSCRIPT_BYTES_MAX = 3 * 1024 * 1024;

export const uploadTranscript = contract({
  name: "upload-transcript",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${meetingPath}/transcript`,
  input: z.strictObject({
    ...inMeeting,
    format: z.literal("webvtt"),
    /**
     * The transcript file's text, as WebVTT, at most 3 MB in UTF-8: the size the person sees for
     * the file, as an import counts its file. Sent as JSON, any real WebVTT fits the API's 4 MB
     * body, since only its line breaks are escaped; a file of mostly escaped characters may still
     * meet that limit.
     */
    body: z
      .string()
      .min(1, "The transcript file is empty.")
      .refine(
        (body) => new TextEncoder().encode(body).length <= TRANSCRIPT_BYTES_MAX,
        "A transcript file is at most 3 MB.",
      ),
  }),
  output: Meeting,
  permissions: ["project.write"],
  confirmation: "Add this transcript to the meeting.",
  errors: ["project-archived", "not-attendee", "transcript-present"],
  description:
    "Takes a meeting's transcript from a WebVTT file uploaded by a member who attends it: its cues become the meeting's segments, each speaker as the file names them, not confirmed, and the meeting's source becomes the upload, by the caller. A meeting that has a transcript is refused. A file that is not WebVTT is refused whole.",
});

const PersonalNotes = z
  .object({
    /** The notepad's document, as the editor saves it; null before the first save. */
    content: z.record(z.string(), z.unknown()).nullable(),
    client_at: answeredInstant.nullable(),
    updated_at: answeredInstant.nullable(),
  })
  .meta({ id: "PersonalNotes" });

export const getPersonalNotes = contract({
  name: "get-personal-notes",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${meetingPath}/notes`,
  input: z.strictObject(inMeeting),
  output: PersonalNotes,
  permissions: ["project.read"],
  ownPagesOnly: true,
  description:
    "The caller's own notes for a meeting, which no one else reads, not an administrator; empty before the first save.",
});

export const savePersonalNotes = contract({
  name: "save-personal-notes",
  group: "meetings",
  kind: "write",
  tier: 1,
  method: "POST",
  path: `${meetingPath}/notes`,
  input: z.strictObject({
    ...inMeeting,
    content: boundedRecord(z.string(), z.unknown(), VALUES_MAX).refine(
      (c) => JSON.stringify(c).length <= 500_000,
      "Your notes are too long.",
    ),
    /** When the caller's device saved them; a save older than the one stored is ignored. */
    client_at: instant,
  }),
  output: PersonalNotes,
  permissions: ["project.read"],
  ownPagesOnly: true,
  idempotent: true,
  archived: "allowed",
  description:
    "Saves the caller's own notes for a meeting they read, kept from everyone else. A save made on the device before the one stored is ignored and answers the stored notes.",
});

const PlatformSummary = z
  .object({
    id: z.string(),
    platform: z.enum(meetingSources),
    /** The product that wrote it, such as Microsoft 365 Copilot. */
    product: z.string(),
    /** "Written by Microsoft 365 Copilot. Not reviewed in OfRecord." */
    label: z.string(),
    notes: z.array(
      z.object({
        title: z.string(),
        text: z.string(),
        points: z.array(z.object({ title: z.string(), text: z.string() })),
      }),
    ),
    action_items: z.array(
      z.object({ title: z.string(), text: z.string(), owner: z.string().nullable() }),
    ),
    fetched_at: answeredInstant,
  })
  .meta({ id: "PlatformSummary" });

export const listPlatformSummaries = contract({
  name: "list-platform-summaries",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: `${meetingPath}/platform-summaries`,
  input: z.strictObject(inMeeting),
  output: z.object({ items: z.array(PlatformSummary) }),
  permissions: ["project.read"],
  description:
    "A meeting platform's own AI summaries of the meeting, newest first, for those who read its transcript: kept apart from the transcript and OfRecord's notes, each labelled as the platform's and not reviewed in OfRecord.",
});

const CalendarConnection = z
  .object({
    provider: z.enum(calendarProviders),
    /** Whether the deployment can connect this provider. */
    available: z.boolean(),
    /** The connected account, null when not connected. */
    account: z.string().nullable(),
    connected_at: answeredInstant.nullable(),
  })
  .meta({ id: "CalendarConnection" });

export const listCalendarConnections = contract({
  name: "list-calendar-connections",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/calendar/connections",
  input: z.strictObject({}),
  output: z.object({
    /** Whether the organization lets people connect a calendar. */
    allowed: z.boolean(),
    items: z.array(CalendarConnection),
  }),
  permissions: [],
  ownPagesOnly: true,
  description:
    "The caller's own calendar connections, one per provider the deployment offers, and whether the organization lets people connect one.",
});

export const connectCalendar = contract({
  name: "connect-calendar",
  group: "meetings",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/calendar/connect",
  input: z.strictObject({ provider: z.enum(calendarProviders) }),
  output: z.object({
    /** Where the browser goes to grant read-only access; it returns to OfRecord. */
    authorize_url: z.string(),
  }),
  permissions: [],
  ownPagesOnly: true,
  // No project is named.
  archived: "allowed",
  errors: ["calendar-off", "calendar-unavailable"],
  description:
    "Starts connecting the caller's own calendar, read only: answers the provider's address the browser goes to, which returns to OfRecord to finish. OfRecord reads only events the caller links to a case.",
});

export const disconnectCalendar = contract({
  name: "disconnect-calendar",
  group: "meetings",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/calendar/{provider}/disconnect",
  input: z.strictObject({ provider: z.enum(calendarProviders) }),
  output: CalendarConnection,
  permissions: [],
  ownPagesOnly: true,
  idempotent: true,
  destructive: true,
  archived: "allowed",
  description: "Disconnects the caller's own calendar and forgets its grant.",
});

const CalendarEvent = z
  .object({
    provider: z.enum(calendarProviders),
    id: z.string(),
    title: z.string(),
    starts_at: answeredInstant,
    ends_at: answeredInstant,
    join_url: z.string().nullable(),
    /** Whether the link is a Teams meeting whose transcript OfRecord can fetch. */
    teams: z.boolean(),
    /** Why the event is about the case, or null. */
    match: z.enum(["linked", "case_number", "record_name"]).nullable(),
    /** The meeting on the case it is already, when linked. */
    meeting_id: z.string().nullable(),
  })
  .meta({ id: "CalendarEvent" });

export const listCalendarEvents = contract({
  name: "list-calendar-events",
  group: "meetings",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/calendar-events",
  input: z.strictObject(inCase),
  output: z.object({
    items: z.array(CalendarEvent),
    unreachable: z.array(z.enum(calendarProviders)),
  }),
  permissions: ["project.read"],
  ownPagesOnly: true,
  errors: ["calendar-off"],
  description:
    "The caller's own calendar events of the next 14 days, read now and kept nowhere, those about the case first: a meeting already linked, the case's number, or its party's name in the title. A provider that could not be read is named in unreachable.",
});

export const meetingContracts = [
  createMeeting,
  getMeeting,
  listTranscriptSegments,
  startCapture,
  resumeCapture,
  pauseCapture,
  stopCapture,
  recordConsent,
  redactTranscriptSegment,
  listMeetings,
  listProjectMeetings,
  linkMeeting,
  uploadTranscript,
  getPersonalNotes,
  savePersonalNotes,
  listPlatformSummaries,
  listCalendarConnections,
  connectCalendar,
  disconnectCalendar,
  listCalendarEvents,
];
