import type { CaptureChannel, FinalSegment } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { runInContext } from "../registry/context.ts";
import type { CaptureGrant, ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { captureOffFor } from "./operations.ts";
import { appendSegments, type WrittenSegment } from "./segments.ts";

/** How far a channel's stored transcript reaches, in milliseconds from the start of the capture. */
export type Watermarks = Record<CaptureChannel, number>;

/** What the relay reads and writes for one capture, as the person capturing, under their session. */
export interface CaptureStore {
  /** Where each channel's stored transcript ends, while this person captures the Meeting; else null. */
  capturing(): Promise<{ watermarks: Watermarks } | null>;
  /** Writes final segments in order, each once; answers those it wrote. */
  write(batch: FinalSegment[]): Promise<WrittenSegment[]>;
  /** Marks the capture degraded, or no longer, with its audit entry and the Meeting's event. */
  degraded(on: boolean): Promise<void>;
}

const subject = (grant: CaptureGrant, what: string) => ({
  auditSubject: {
    kind: "job" as const,
    detail: { kind: `capture.${what}`, meeting_id: grant.meetingId },
  },
});

export function captureStore(deps: ServiceDeps, grant: CaptureGrant): CaptureStore {
  const { meetingId, projectId, caller } = grant;
  return {
    capturing: () =>
      runInContext(deps, caller, subject(grant, "connect"), async (ctx) => {
        const [meeting] = await rows<{ capture_state: string; capture_actor_id: string | null }>(
          ctx.tx,
          sql`SELECT capture_state, capture_actor_id FROM meetings
               WHERE id = ${meetingId} AND project_id = ${projectId}`,
        );
        const live =
          meeting?.capture_state === "starting" || meeting?.capture_state === "capturing";
        if (!(live && meeting?.capture_actor_id === caller.actor.id)) return null;
        // Capture turned off since it started is not taken up again (static review SA-6).
        if ((await captureOffFor(ctx, meetingId)) !== null) return null;
        const reached = await rows<{ channel: number; ends: number }>(
          ctx.tx,
          sql`SELECT channel, max(ends_ms) AS ends FROM transcript_segments
               WHERE meeting_id = ${meetingId} AND channel IS NOT NULL GROUP BY channel`,
        );
        const watermarks: Watermarks = { 0: 0, 1: 0 };
        for (const r of reached) watermarks[r.channel as CaptureChannel] = Number(r.ends);
        return { watermarks };
      }),

    degraded: (on) =>
      runInContext(deps, caller, subject(grant, "degraded"), async (ctx) => {
        await ctx.tx.execute(
          sql`UPDATE meetings
                 SET capture_degraded_at = ${on ? sql`coalesce(capture_degraded_at, ${ctx.now})` : null}
               WHERE id = ${meetingId}`,
        );
        await audit(ctx.tx, scopeOf(ctx), {
          kind: on ? "meeting.capture_degraded" : "meeting.capture_recovered",
          actorId: caller.actor.id,
          channel: caller.channel,
          subjectKind: "meeting",
          subjectId: meetingId,
          detail: {},
        });
        ctx.emit([
          {
            type: "meeting.changed",
            subjectId: meetingId,
            projectId,
            payload: { capture: on ? "degraded" : "recovered" },
          },
        ]);
      }),
    write: (batch) =>
      runInContext(deps, caller, subject(grant, "write"), async (ctx) =>
        appendSegments(
          ctx,
          {
            meetingId,
            projectId,
            adapter: deps.ports.transcription?.describe().adapter ?? "unknown",
            channelSpeaker: { actorId: caller.actor.id, name: caller.actor.displayName },
          },
          // Nothing is kept once capture is off for the meeting, whatever the stream still sends.
          (await captureOffFor(ctx, meetingId)) === null
            ? keptOf(batch, await consentedFrom(ctx.tx, meetingId))
            : [],
        ),
      ),
  };
}

/**
 * From when the others in the meeting may be kept (ADR 0018, section 6; static review SA-7): only
 * once the notice was spoken and, where the settings ask every attendee to acknowledge, every
 * Member has (what turns a starting capture to capturing), and from where the spoken notice landed.
 * Null keeps none of theirs: segments heard while the capture was starting are dropped.
 */
async function consentedFrom(tx: Tx, meetingId: string): Promise<number | null> {
  const [m] = await rows<{ ready: boolean; notice_ms: number | null }>(
    tx,
    sql`SELECT EXISTS (SELECT 1 FROM meeting_consent_events WHERE meeting_id = m.id AND kind = 'notice_spoken')
               AND (coalesce(m.capture_settings->>'acknowledgement', '') <> 'all_explicit'
                    OR NOT EXISTS (
                      SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.kind = 'member'
                         AND a.actor_id <> m.capture_actor_id
                         AND NOT EXISTS (SELECT 1 FROM meeting_consent_events e
                                          WHERE e.meeting_id = m.id AND e.kind = 'acknowledged' AND e.attendee_id = a.id)))
               AS ready,
               (SELECT min(s.starts_ms) FROM meeting_consent_events e
                  JOIN transcript_segments s ON s.id = e.segment_id
                 WHERE e.meeting_id = m.id AND e.kind = 'notice_spoken') AS notice_ms
          FROM meetings m WHERE m.id = ${meetingId}`,
  );
  return m?.ready ? Number(m.notice_ms ?? 0) : null;
}

/** The capturer's own channel always; the others' only from when they may be kept. */
const keptOf = (batch: FinalSegment[], from: number | null) =>
  batch.filter((s) => s.channel === 0 || (from !== null && s.startsMs >= from));
