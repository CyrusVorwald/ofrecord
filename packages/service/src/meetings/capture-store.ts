import type { CaptureChannel, FinalSegment } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { runInContext } from "../registry/context.ts";
import type { CaptureGrant, ServiceDeps } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { appendSegments, type WrittenSegment } from "./segments.ts";

/** How far a channel's stored transcript reaches, in milliseconds from the start of the capture. */
export type Watermarks = Record<CaptureChannel, number>;

/** What the relay reads and writes for one capture, as the person capturing, under their session. */
export interface CaptureStore {
  /** Where each channel's stored transcript ends, while this person captures the Meeting; else null. */
  capturing(): Promise<{ watermarks: Watermarks } | null>;
  /** Writes final segments in order, each once; answers those it wrote. */
  write(batch: FinalSegment[]): Promise<WrittenSegment[]>;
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
        const reached = await rows<{ channel: number; ends: number }>(
          ctx.tx,
          sql`SELECT channel, max(ends_ms) AS ends FROM transcript_segments
               WHERE meeting_id = ${meetingId} AND channel IS NOT NULL GROUP BY channel`,
        );
        const watermarks: Watermarks = { 0: 0, 1: 0 };
        for (const r of reached) watermarks[r.channel as CaptureChannel] = Number(r.ends);
        return { watermarks };
      }),

    write: (batch) =>
      runInContext(deps, caller, subject(grant, "write"), (ctx) =>
        appendSegments(
          ctx,
          {
            meetingId,
            projectId,
            adapter: deps.ports.transcription?.describe().adapter ?? "unknown",
            channelSpeaker: { actorId: caller.actor.id, name: caller.actor.displayName },
          },
          batch,
        ),
      ),
  };
}
