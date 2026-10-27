import type { CaptureChannel, FinalSegment } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { runInContext } from "../registry/context.ts";
import type { CaptureGrant, ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { captureOffFor, othersMayBeKept } from "./operations.ts";
import { appendSegments, type WrittenSegment } from "./segments.ts";

/** How far a channel's stored transcript reaches, in milliseconds from the start of the capture. */
export type Watermarks = Record<CaptureChannel, number>;

/** What the relay reads and writes for one capture, as the person capturing, under their session. */
export interface CaptureStore {
  /** Where each channel's stored transcript ends, while this person captures the Meeting; else null. */
  capturing(): Promise<{ watermarks: Watermarks } | null>;
  /**
   * Writes final segments in order, each once, while this person captures the Meeting live;
   * answers those it wrote, and `stopped`, the stored state, where the capture is no longer live
   * for them, so the stream settles itself (service E-6). `settled` is the flush of a stream the
   * server settled to paused or ended: it stopped taking input then, so what it holds was heard
   * before, and it is kept though the state is no longer live.
   */
  write(
    batch: FinalSegment[],
    options?: { settled?: boolean },
  ): Promise<{ written: WrittenSegment[]; stopped: "paused" | "ended" | null }>;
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
        if (!(await liveCapture(ctx.tx, grant)).live) return null;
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
    write: (batch, { settled = false } = {}) =>
      runInContext(deps, caller, subject(grant, "write"), async (ctx) => {
        const at = await liveCapture(ctx.tx, grant);
        // Nothing is kept unless this person captures the Meeting, live or just settled, and
        // capture is not off for it, whatever the stream still sends.
        const keeps =
          (at.live || (settled && at.mine)) && (await captureOffFor(ctx, meetingId)) === null;
        const written = await appendSegments(
          ctx,
          {
            meetingId,
            projectId,
            adapter: deps.ports.transcription?.describe().adapter ?? "unknown",
            channelSpeaker: { actorId: caller.actor.id, name: caller.actor.displayName },
          },
          keeps ? keptOf(batch, await consentedFrom(ctx.tx, meetingId)) : [],
        );
        const stopped = at.live || settled ? null : at.state === "paused" ? "paused" : "ended";
        return { written, stopped };
      }),
  };
}

/**
 * The Meeting's capture state, and whether the grant's person captures it (`mine`) and it is live
 * for them, starting or capturing: the one test every capture read and write makes (service E-6).
 */
async function liveCapture(tx: Tx, grant: CaptureGrant) {
  const [m] = await rows<{ capture_state: string; capture_actor_id: string | null }>(
    tx,
    sql`SELECT capture_state, capture_actor_id FROM meetings
         WHERE id = ${grant.meetingId} AND project_id = ${grant.projectId}`,
  );
  const mine = m?.capture_actor_id === grant.caller.actor.id;
  const live = mine && (m?.capture_state === "starting" || m?.capture_state === "capturing");
  return { state: m?.capture_state ?? null, mine, live };
}

/**
 * From when the others in the meeting may be kept (ADR 0018, section 6; static review SA-7): only
 * once `othersMayBeKept`, the test that turns a starting capture to capturing, and from where the
 * spoken notice landed.
 * Null keeps none of theirs: segments heard while the capture was starting are dropped.
 */
async function consentedFrom(tx: Tx, meetingId: string): Promise<number | null> {
  const [m] = await rows<{ ready: boolean; notice_ms: number | null }>(
    tx,
    sql`SELECT ${othersMayBeKept} AS ready,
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
