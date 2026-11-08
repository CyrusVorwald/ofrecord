import { queryOptions, useQuery } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { metaOptions } from "./assistant";
import { everyPage } from "./collections";
import { formatWeekdayTime } from "./format";
import { keys, readFreshness } from "./keys";

/**
 * A case's meetings (ADR 0018; docs/client/meetings.md, Meetings): soft data read from the
 * server; capture starts only once the server recorded the gate's answer.
 */
export type Meeting = Output<"get-meeting">;
export type Segment = Output<"list-transcript-segments">["items"][number];
export type PlatformSummary = Output<"list-platform-summaries">["items"][number];
export type CalendarEventRow = Output<"list-calendar-events">["items"][number];

interface OnCase {
  project_id: string;
  case_id: string;
}
interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/**
 * Whether OfRecord's own meetings are on here: capture, the invitations it sends, and people's
 * calendars, paused in every deployment unless its profile turns them on (DECISIONS.md). False
 * until the deployment says.
 */
export const useNativeMeetings = () =>
  useQuery({ ...metaOptions(), select: (m) => m.features.native_meetings }).data === true;

export const meetingOptions = (at: OnMeeting) =>
  queryOptions({
    queryKey: keys.meeting(at.meeting_id),
    queryFn: ({ signal }) => apiFetch("get-meeting", at, { signal }),
  });

export const transcriptOptions = (at: OnMeeting) =>
  queryOptions({
    queryKey: keys.transcript(at.meeting_id),
    // Every page, in the order said, so a long meeting's transcript is read whole.
    queryFn: ({ signal }) => everyPage("list-transcript-segments", { ...at, limit: 200 }, signal),
  });

export const notesOptions = (at: OnMeeting) =>
  queryOptions({
    queryKey: keys.personalNotes(at.meeting_id),
    queryFn: ({ signal }) => apiFetch("get-personal-notes", at, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });

export const summariesOptions = (at: OnMeeting) =>
  queryOptions({
    queryKey: keys.platformSummaries(at.meeting_id),
    queryFn: ({ signal }) => apiFetch("list-platform-summaries", at, { signal }),
  });

export const calendarConnections = () =>
  queryOptions({
    queryKey: keys.calendarConnections(),
    staleTime: readFreshness.calendarConnections.ms,
    queryFn: ({ signal }) => apiFetch("list-calendar-connections", {}, { signal }),
  });

export const calendarEvents = (at: OnCase) =>
  queryOptions({
    queryKey: keys.calendarEvents(at.case_id),
    queryFn: ({ signal }) => apiFetch("list-calendar-events", at, { signal }),
    staleTime: readFreshness.calendarEvents.ms,
  });

/** The record names a transcript's source in words (DECISIONS.md, ADR 0018 group). */
export function sourceWords(m: Pick<Meeting, "source" | "platform_state" | "capture_state">) {
  if (m.source === "teams") return platformWords[m.platform_state ?? "waiting"];
  if (m.source === "upload") return "Uploaded transcript";
  return captureWords[m.capture_state];
}

const platformWords: Record<NonNullable<Meeting["platform_state"]>, string> = {
  waiting: "Microsoft Teams, transcript after the meeting",
  fetched: "Transcript from Microsoft Teams",
  blocked_by_policy: "Your organization's Teams policy blocks transcripts",
  not_transcribed: "Teams did not make a transcript of this meeting",
};

const captureWords: Record<Meeting["capture_state"], string> = {
  scheduled: "Scheduled",
  starting: "Starting",
  capturing: "Transcribing",
  paused: "Paused",
  ended: "Transcribed by OfRecord",
};

/** Where a segment's speaker comes from, in words beside the name. */
export function speakerWords(s: Segment): string | null {
  if (s.model_name === "teams") return "from Microsoft Teams";
  if (s.speaker_source === "confirmed") return null;
  return s.speaker_source === "platform" ? "not confirmed" : null;
}

/**
 * A meeting's day and time in the reader's zone and time format: "Thu 16 Oct, 14:00 BST" (review
 * S11).
 */
export const meetingWhen = (instant: string): string => formatWeekdayTime(instant);

/** Minutes and seconds into the meeting, as a transcript shows them: "4:05", "1:02:09". */
export function offsetWords(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Whether the meeting has a transcript, whoever may read it: uploaded, fetched, or captured. */
const hasTranscript = (m: Pick<Meeting, "source" | "platform_state" | "capture_state">) => {
  if (m.source === "upload") return true;
  if (m.source === "teams") return m.platform_state === "fetched";
  return m.capture_state !== "scheduled";
};

/**
 * What the transcript says while it shows no line: to someone who did not attend a meeting that has
 * one, that it is for those who attended (ADR 0018, access); else by where it comes from and how far
 * its capture is.
 */
export function emptyWords(
  m: Pick<Meeting, "source" | "platform_state" | "capture_state">,
  attends: boolean,
): string {
  if (!attends && hasTranscript(m)) return "The transcript is for the people who attended.";
  if (m.source === "teams") return sourceWords(m);
  if (m.capture_state === "scheduled")
    return attends ? "No transcript yet. Upload the meeting's transcript." : "No transcript yet.";
  if (m.capture_state === "starting" || m.capture_state === "capturing") return "Listening…";
  return "No transcript lines.";
}
