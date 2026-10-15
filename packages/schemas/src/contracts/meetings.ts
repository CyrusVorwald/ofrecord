import { z } from "zod";
import { emailAddress, instant, rowId } from "../inputs.ts";
import {
  attendeeKinds,
  CaptureRuleRef,
  captureRuleActions,
  captureStates,
  consentEventKinds,
  meetingAcknowledgements,
  meetingAiSettings,
  meetingCaptureSettings,
  meetingSources,
  speakerSources,
} from "../meetings.ts";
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
    occurred_at: z.string(),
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
    starts_at: z.string(),
    ends_at: z.string().nullable(),
    source: z.enum(meetingSources),
    capture_state: z.enum(captureStates),
    capture_actor_id: z.string().nullable(),
    /** Since when audio has arrived with nothing transcribed; null while transcription keeps up. */
    capture_degraded_since: z.string().nullable(),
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
    adapter: z.string(),
    model_name: z.string(),
    model_version: z.string(),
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
      expires_at: z.string(),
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
  z.strictObject({ name: z.string().trim().min(1).max(200), email: emailAddress.optional() }),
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
    title: z.string().trim().min(1).max(200),
    starts_at: instant,
    ends_at: instant.optional(),
    /** Who else is invited; the caller is always an attendee. */
    attendees: z.array(AttendeeInput).max(100).optional(),
  }),
  output: Meeting,
  permissions: ["project.write"],
  confirmation: "Add the meeting {title} to this case.",
  errors: ["project-archived"],
  description:
    "Adds a meeting about one case the caller can read, with its time and who is invited, the caller among them. Its transcript is OfRecord's own capture. Nothing on the case changes.",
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
  input: z.strictObject({
    ...inMeeting,
    /** Only segments after this sequence. */
    after: z.coerce.number().int().min(0).optional(),
  }),
  output: z.object({ items: z.array(TranscriptSegment) }),
  permissions: ["project.read"],
  description:
    "A meeting's transcript in order, for the members who attended it: each final segment with its time, speaker, how the speaker is known, and the model that wrote it. Interim text is never kept.",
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

export const recordConsent = contract({
  name: "record-consent",
  group: "meetings",
  kind: "write",
  tier: 2,
  method: "POST",
  path: `${meetingPath}/consent`,
  input: z.strictObject({
    ...inMeeting,
    kind: z.enum([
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
  errors: ["capture-not-running", "not-attendee"],
  confirmation: "Record this in the meeting's consent.",
  description:
    "Records one layer of notice or consent: the spoken notice at the start or repeated for someone late, a member's own acknowledgement, an attendee notified by the announcement, an objection, which pauses capture, or a speaker left out. The first spoken notice turns a starting capture to capturing.",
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
];
