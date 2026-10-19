import { keys } from "@/lib/keys";
import type { Meeting, MeetingRow, Segment } from "@/lib/meetings";
import { PROJECT_ID, people } from "./stories";

/** `get-meta` where OfRecord's own meetings are on: capture, invitations, and calendars (paused by default). */
export const nativeMeta = [
  keys.meta(),
  {
    features: { native_meetings: true, assistant: false },
    api_versions: {},
    operations: [],
    toolsets: [],
    release: "dev",
  },
];

// What the meeting stories share: a meeting, its rows, and its transcript, each a sentinel.

export const MEETING_ID = "0190a000-0000-7000-8000-00000000f001";

export function meeting(fields: Partial<Meeting> = {}): Meeting {
  return {
    id: MEETING_ID,
    project_id: PROJECT_ID,
    title: "Sentinel risk review",
    starts_at: "2026-10-16T14:00:00.000Z",
    ends_at: "2026-10-16T14:30:00.000Z",
    source: "ofrecord",
    platform_state: null,
    capture_state: "scheduled",
    capture_actor_id: null,
    capture_degraded_since: null,
    case_ids: [],
    attendees: [
      {
        id: "a1",
        actor_id: people.ada.id,
        name: people.ada.name,
        email: null,
        kind: "member",
        attended: false,
      },
      {
        id: "a2",
        actor_id: people.rowan.id,
        name: people.rowan.name,
        email: null,
        kind: "member",
        attended: false,
      },
    ],
    consent_events: [],
    settings: {
      capture: "transcript",
      ai: "off",
      acknowledgement: "members_click",
      notice_text: "Sentinel notice: this meeting is transcribed by OfRecord for the case record.",
    },
    capture_unavailable: null,
    ...fields,
  };
}

export function meetingRow(n: number, fields: Partial<MeetingRow> = {}): MeetingRow {
  return {
    id: `0190a000-0000-7000-8000-00000000f00${n}`,
    title: `Sentinel meeting ${n}`,
    starts_at: "2026-10-16T14:00:00.000Z",
    ends_at: null,
    source: "ofrecord",
    platform_state: null,
    capture_state: "scheduled",
    attendees: 2,
    has_transcript: false,
    created_by_actor_id: people.ada.id,
    ...fields,
  };
}

export function segment(n: number, fields: Partial<Segment> = {}): Segment {
  return {
    id: `0190a000-0000-7000-8000-00000000e10${n}`,
    sequence: n,
    starts_ms: n * 4000,
    ends_ms: n * 4000 + 3000,
    text: `Sentinel line ${n}.`,
    channel: n % 2 === 0 ? 0 : 1,
    speaker_label: n % 2 === 0 ? people.ada.name : null,
    speaker_source: "channel",
    speaker_actor_id: n % 2 === 0 ? people.ada.id : null,
    adapter: "fixture",
    model_name: "scripted",
    model_version: "1",
    redacted: false,
    excluded: false,
    ...fields,
  };
}
