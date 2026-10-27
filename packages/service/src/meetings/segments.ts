import { uuidv7 } from "@ofrecord/db/ids";
import { type ExcludedAttendee, excludedSpeaker } from "@ofrecord/engine";
import type { FinalSegment } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { databaseCode, notFound, refused } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { lockTx } from "../sql.ts";

/**
 * The one way a Meeting's transcript is written, whatever its source (ADR 0018, section 2;
 * `/private/tmp/claude-501/wave6/transcript-contract.md`): the transcription port's final segments,
 * numbered in order after those stored, and one `transcript.changed` event for the batch. A
 * captured segment, which has a channel, is kept once per Meeting, channel, and start. One with no
 * channel, a platform's or an uploaded transcript's, is not: the unique index takes no two nulls as
 * the same, so its callers write such a transcript once (a waiting `platform_state` under
 * FOR UPDATE; an upload refused where segments exist) until that index treats nulls as equal
 * (service E-13). The capture relay writes through it; a platform's or an uploaded transcript
 * does too. A segment heard from an attendee left out of the transcript is
 * stored only as a gap marker (`excluded_attendee_id`, no text, no speaker).
 */
export interface SegmentTarget {
  meetingId: string;
  projectId: string;
  /** The transcription adapter that produced the segments, as `describe()` names it. */
  adapter: string;
  /**
   * Who spoke on the capturing person's own channel (0): they are the speaker, their name the
   * label. Absent for a platform's transcript, whose labels are the platform's.
   */
  channelSpeaker?: { actorId: string; name: string };
  /**
   * A platform's speakers by the name it gives them, to the Member each is (wave 6, slice C): a
   * Teams transcript's voice tags are the attendees' signed-in names, so the speaker is known by the
   * platform's identity, never by their voice.
   */
  platformSpeakers?: ReadonlyMap<string, string>;
}

export interface WrittenSegment {
  id: string;
  sequence: number;
  channel: number | null;
  starts_ms: number;
}

/**
 * The attendees left out of the transcript (`speaker_excluded`), each as the matcher reads them,
 * and who captures the Meeting, whose own channel is theirs.
 */
async function exclusionsOf(ctx: OperationContext, meetingId: string) {
  const excluded = await rows<ExcludedAttendee & { capturer: string | null }>(
    ctx.tx,
    sql`SELECT a.id, a.actor_id AS "actorId", a.name, a.platform_identity AS "platformIdentity",
               m.capture_actor_id AS capturer
          FROM meeting_consent_events e
          JOIN meeting_attendees a ON a.id = e.attendee_id
          JOIN meetings m ON m.id = e.meeting_id
         WHERE e.meeting_id = ${meetingId} AND e.kind = 'speaker_excluded'`,
  );
  return { excluded, capturer: excluded[0]?.capturer ?? null };
}

/**
 * A segment as it is stored: as heard, or, when it was heard from an excluded attendee, a gap
 * marker that keeps its time and drops its text and speaker, so nothing they said is stored or
 * read by anyone, the assistant included.
 */
function stored(
  s: FinalSegment,
  left: ExcludedAttendee | null,
): FinalSegment & { excludedId: string | null } {
  if (!left) return { ...s, excludedId: null };
  return { ...s, text: "", speakerLabel: null, excludedId: left.id };
}

async function insertSegment(
  ctx: OperationContext,
  to: SegmentTarget,
  s: FinalSegment & { excludedId: string | null },
  sequence: number,
): Promise<string | null> {
  const you = s.channel === 0 && !s.excludedId ? to.channelSpeaker : undefined;
  const named = s.speakerLabel ? (to.platformSpeakers?.get(s.speakerLabel) ?? null) : null;
  const [row] = await rows<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO transcript_segments
          (id, organization_id, project_id, meeting_id, sequence, starts_ms, ends_ms, text,
           channel, speaker_label, speaker_source, speaker_actor_id, adapter, model_name,
           model_version, excluded_attendee_id, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${to.projectId}, ${to.meetingId}, ${sequence},
           ${s.startsMs}, ${s.endsMs}, ${s.text}, ${s.channel},
           ${you ? you.name : s.speakerLabel}, ${s.speakerSource},
           ${you ? you.actorId : named}, ${to.adapter}, ${s.model.name}, ${s.model.version},
           ${s.excludedId}, ${ctx.actor.id})
        ON CONFLICT (meeting_id, channel, starts_ms) DO NOTHING
        RETURNING id`,
  );
  return row?.id ?? null;
}

/**
 * Appends `batch` to the Meeting's transcript; answers the segments it wrote, a captured segment's
 * repeat skipped (a segment with no channel is not, as the file's note says).
 */
export async function appendSegments(
  ctx: OperationContext,
  to: SegmentTarget,
  batch: readonly FinalSegment[],
): Promise<WrittenSegment[]> {
  // One writer numbers a Meeting's segments at a time.
  await lockTx(ctx.tx, "transcript", to.meetingId);
  const [last] = await rows<{ n: number | null }>(
    ctx.tx,
    sql`SELECT max(sequence) AS n FROM transcript_segments WHERE meeting_id = ${to.meetingId}`,
  );
  let next = Number(last?.n ?? 0) + 1;
  const { excluded, capturer } = await exclusionsOf(ctx, to.meetingId);
  const written: WrittenSegment[] = [];
  for (const heard of batch) {
    const s = stored(heard, excludedSpeaker(heard, excluded, capturer));
    const id = await insertSegment(ctx, to, s, next);
    if (!id) continue;
    written.push({ id, sequence: next, channel: s.channel, starts_ms: s.startsMs });
    next += 1;
  }
  if (written.length)
    ctx.emit([
      {
        type: "transcript.changed",
        subjectId: to.meetingId,
        projectId: to.projectId,
        payload: { segments: written.length, through_sequence: next - 1 },
      },
    ]);
  return written;
}

/**
 * Removes one segment's words through the owner's function, the one redaction path (wave 6, slice
 * F; `redact_transcript_segment`): only a Member who attended the Meeting or captured it may, and a
 * legal hold that covers it refuses it. Answers the SHA-256 of the words removed, which the record
 * keeps in their place.
 */
export async function redactSegment(ctx: OperationContext, segmentId: string): Promise<string> {
  try {
    const [row] = await rows<{ sha256: string }>(
      ctx.tx,
      sql`SELECT redact_transcript_segment(${segmentId}) AS sha256`,
    );
    return row?.sha256 ?? "";
  } catch (error) {
    if (databaseCode(error) === "OFRHD")
      throw refused({
        code: "transcript-held",
        message: "A legal hold covers this transcript, so its words cannot be removed.",
      });
    if (databaseCode(error) === "P0002") throw notFound("That segment was not found.");
    throw error;
  }
}

/**
 * The segments already stored that were heard from `attendeeId`, as `appendSegments` would have
 * left them out had the attendee been excluded before (`excludedSpeaker`), or named as them by the
 * platform; words not yet removed only.
 */
export async function storedLinesOf(
  ctx: OperationContext,
  meetingId: string,
  attendeeId: string,
): Promise<string[]> {
  const [attendee] = await rows<ExcludedAttendee & { capturer: string | null }>(
    ctx.tx,
    sql`SELECT a.id, a.actor_id AS "actorId", a.name, a.platform_identity AS "platformIdentity",
               m.capture_actor_id AS capturer
          FROM meeting_attendees a JOIN meetings m ON m.id = a.meeting_id
         WHERE a.id = ${attendeeId} AND a.meeting_id = ${meetingId}`,
  );
  if (!attendee) return [];
  const stored = await rows<{
    id: string;
    channel: number | null;
    speaker_label: string | null;
    speaker_actor_id: string | null;
  }>(
    ctx.tx,
    sql`SELECT id, channel, speaker_label, speaker_actor_id FROM transcript_segments
         WHERE meeting_id = ${meetingId} AND redacted_at IS NULL AND excluded_attendee_id IS NULL
           AND text <> '' ORDER BY sequence`,
  );
  return stored
    .filter(
      (g) =>
        (attendee.actorId !== null && g.speaker_actor_id === attendee.actorId) ||
        excludedSpeaker(
          { channel: g.channel, speakerLabel: g.speaker_label },
          [attendee],
          attendee.capturer,
        ) !== null,
    )
    .map((g) => g.id);
}
