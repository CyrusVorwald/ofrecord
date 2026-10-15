import { uuidv7 } from "@ofrecord/db/ids";
import type { FinalSegment } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { lockTx } from "../sql.ts";

/**
 * The one way a Meeting's transcript is written, whatever its source (ADR 0018, section 2;
 * `/private/tmp/claude-501/wave6/transcript-contract.md`): the transcription port's final segments,
 * numbered in order after those stored, each once per Meeting, channel, and start, and one
 * `transcript.changed` event for the batch. The capture relay writes through it; a platform's or
 * an uploaded transcript does too.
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
}

export interface WrittenSegment {
  id: string;
  sequence: number;
  channel: number | null;
  starts_ms: number;
}

async function insertSegment(
  ctx: OperationContext,
  to: SegmentTarget,
  s: FinalSegment,
  sequence: number,
): Promise<string | null> {
  const you = s.channel === 0 ? to.channelSpeaker : undefined;
  const [row] = await rows<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO transcript_segments
          (id, organization_id, project_id, meeting_id, sequence, starts_ms, ends_ms, text,
           channel, speaker_label, speaker_source, speaker_actor_id, adapter, model_name,
           model_version, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${to.projectId}, ${to.meetingId}, ${sequence},
           ${s.startsMs}, ${s.endsMs}, ${s.text}, ${s.channel},
           ${you ? you.name : s.speakerLabel}, ${s.speakerSource},
           ${you ? you.actorId : null}, ${to.adapter}, ${s.model.name}, ${s.model.version}, ${ctx.actor.id})
        ON CONFLICT (meeting_id, channel, starts_ms) DO NOTHING
        RETURNING id`,
  );
  return row?.id ?? null;
}

/** Appends `batch` to the Meeting's transcript; answers the segments it wrote, a repeat skipped. */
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
  const written: WrittenSegment[] = [];
  for (const s of batch) {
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
