import type { ActorKind } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { isServiceError, whileBusy } from "../errors.ts";
import { briefChanged } from "../events.ts";
import { defineJobKind } from "../jobs/define.ts";
import { meetingsWithAiOff } from "../meetings/operations.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { BRIEF_JOB, endBrief, makeBrief, storeBrief } from "./brief-operations.ts";

/**
 * The case brief made after a meeting without asking (ADR 0018, section 4; DECISIONS.md, owner's
 * default 8): once a meeting has ended and its transcript passes 2,500 characters, the brief of
 * each Case it is about is drafted as a private Draft for the person who uploaded or linked the
 * meeting, and for no one else. That person's upload or link is the turn the assistant acts in, so
 * the job works it as them, reading only what they read; below the threshold, the Brief tab's
 * button makes it.
 */

/** Granola's threshold: a short call does not merit a model's call (DECISIONS.md). */
const BRIEF_AFTER_CHARACTERS = 2500;

const NAME = BRIEF_JOB;

/** The refusals that leave nothing to make, as distinct from a failure to try again. */
const settledWithout = new Set(["not_found", "not_permitted", "refused"]);

/**
 * Enqueues the brief of each Case of the meeting for `forActorId`, in the transaction that wrote
 * the transcript, once the meeting has ended and its words (never a left-out speaker's) pass the
 * threshold, and never for a meeting whose AI is off (ADR 0018, section 6). One job per Case and
 * person waits at a time: a second transcript, of this meeting or another, merges into the one not
 * yet started, so the model is asked once (wave 6 fix phase, F8).
 */
export async function briefAfterTranscript(
  ctx: OperationContext,
  meetingId: string,
  forActorId: string,
): Promise<number> {
  const found = await rows<{ project_id: string; case_id: string }>(
    ctx.tx,
    sql`SELECT m.project_id, mc.case_id FROM meetings m JOIN meeting_cases mc ON mc.meeting_id = m.id
         WHERE m.id = ${meetingId}
           AND (m.capture_state = 'ended' OR m.platform_state = 'fetched' OR m.ends_at <= ${ctx.now})
           AND (SELECT coalesce(sum(length(s.text)), 0) FROM transcript_segments s
                 WHERE s.meeting_id = m.id AND s.excluded_attendee_id IS NULL AND s.redacted_at IS NULL)
               > ${BRIEF_AFTER_CHARACTERS}`,
  );
  if (found.length === 0 || (await meetingsWithAiOff(ctx, [meetingId])).has(meetingId)) return 0;
  await caseBriefAfterTranscript.enqueueAll(
    ctx.tx,
    scopeOf(ctx),
    found.map((f) => ({ ...f, meeting_id: meetingId, actor_id: forActorId })),
  );
  return found.length;
}

export const caseBriefAfterTranscript = defineJobKind({
  name: NAME,
  failure: null,
  quiet: "A brief that cannot be made loses nothing: the person drafts it from the Brief tab.",
  payload: z.object({
    project_id: z.string(),
    case_id: z.string(),
    meeting_id: z.string(),
    actor_id: z.string(),
  }),
  // Per Case and person, not per meeting; `waiting`, since the brief reads the Case when it runs: a
  // transcript that lands while one is being made queues the next behind it (graphile-worker's mode).
  key: (p) => `${NAME}:${p.case_id}:${p.actor_id}`,
  keyMode: "waiting",
  maxAttempts: 3,
  // Short, since the worker renews a lease while the job runs: a worker that died is noticed by
  // the next maintenance after a minute, not after five (wave 6 fix phase, F9).
  leaseSeconds: 60,
  // The Brief tab reads "drafting" from this job (`briefQueued`), so its end, made, settled without
  // a brief, or out of attempts, is told once the job is settled, and the tab reads the brief again
  // on it (quality web-5b, A-5).
  ended: (job) => [briefChanged(job.payload)],
  async perform(job, worker) {
    const { project_id, case_id, meeting_id, actor_id } = job.payload;
    const person = await worker.transaction((ctx) =>
      one<{ id: string; kind: ActorKind; display_name: string }>(
        ctx.tx,
        sql`SELECT id, kind, display_name FROM actors WHERE id = ${actor_id} AND kind = 'member'`,
      ),
    );
    // A deployment with no text adapter makes no brief (ADR 0005, section 7).
    if (!person || !worker.deps.ports.text) return;
    const actor = { id: person.id, kind: person.kind, displayName: person.display_name };
    const caller = {
      session: { organizationId: job.organization_id, actorId: person.id },
      actor,
      channel: "web" as const,
    };
    try {
      // Keyed by the job, so its next try finds what this one stored: a ready brief it leaves as
      // it is, or one a lost lease left drafting, whose Drafts it sets aside (quality F-7).
      const prepared = await makeBrief(
        worker.deps,
        caller,
        { projectId: project_id, caseId: case_id },
        "transcript",
        { key: job.id, takeOver: true },
        meeting_id,
      );
      await whileBusy(() => worker.actingAs(actor, (ctx) => storeBrief(ctx, prepared))).catch(
        async (error: unknown) => {
          // Not stored, so the brief ends failed, its Drafts set aside, before the job is tried again.
          await endBrief(worker.deps, caller, prepared.briefId);
          throw error;
        },
      );
    } catch (error) {
      // The assistant off, the case no longer readable, a meeting whose AI is off, or the person no
      // longer allowed: nothing to make, and the person can still ask on the Brief tab. Anything
      // else fails the job, so it is tried again and, at its last try, recorded (static review A8).
      if (!(isServiceError(error) && settledWithout.has(error.code))) throw error;
    }
  },
});
