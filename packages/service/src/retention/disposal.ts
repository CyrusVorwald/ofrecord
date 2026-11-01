import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { jobFailure, transcriptDisposalAt } from "@ofrecord/engine";
import { type RetentionClass, retentionRuleFor, StoredProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { enqueueOncePerDay } from "../jobs/daily.ts";
import { defineJobKind } from "../jobs/define.ts";
import { holdersOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, withSession } from "../session/index.ts";

/**
 * The disposal job (ADR 0018, section 8; docs/security.md, Retention): once a day per
 * Organization, as its System Actor, it removes what a retention class says has gone past its
 * time, through the owner's functions alone, which skip what a legal hold covers and record each
 * removal by id and SHA-256 in `disposals`. Two classes are removed: an unadded transcript
 * (`intermediary_transcript`) and notes their writer deleted (`personal_notes`). Every other class
 * is kept with its Case or never stored.
 */

const DISPOSAL_JOB = "dispose-material";
const DAY_MS = 86_400_000;

const dayOf = (now: Date) => now.toISOString().slice(0, 10);

interface MeetingRow {
  id: string;
  starts_at: Date;
  minutes_sent_at: Date | null;
  definition: unknown;
}

/**
 * The rule in force for a class on a Meeting: its first Case's Process version's, else the default.
 * Both classes this job removes keep material for a number of days, never with the Case, so a rule
 * without one is a broken schedule, not a default to fill in.
 */
function ruleOf(m: MeetingRow, cls: "intermediary_transcript" | "personal_notes") {
  // A Meeting about no Case takes the default; a stored definition that does not read fails loudly.
  const stored = m.definition == null ? undefined : StoredProcessDefinition.parse(m.definition);
  const rule = retentionRuleFor(stored?.retention, cls);
  if (rule.days === null) throw new Error(`The retention rule for ${cls} names no period.`);
  return { ...rule, days: rule.days };
}

/**
 * Every Meeting of the Organization with something to remove, an uncited transcript or deleted
 * notes never added (`meetings_due_for_disposal`, service B-7), with the Process version of its
 * first Case, if any; whether each is due yet is the engine's rule, judged per Meeting below.
 */
const meetingsOf = (ctx: OperationContext) =>
  rows<MeetingRow>(
    ctx.tx,
    sql`SELECT m.id, m.starts_at, m.minutes_sent_at,
               (SELECT pv.definition FROM meeting_cases mc JOIN cases c ON c.id = mc.case_id
                  JOIN process_versions pv ON pv.id = c.process_version_id
                 WHERE mc.meeting_id = m.id ORDER BY mc.position, mc.id LIMIT 1) AS definition
          FROM meetings m WHERE m.id IN (SELECT meetings_due_for_disposal())
         ORDER BY m.starts_at, m.id`,
  );

async function recordDisposed(
  ctx: OperationContext,
  disposalId: string,
  m: MeetingRow,
  cls: RetentionClass,
) {
  const done = await one<{ count: number; citation: string }>(
    ctx.tx,
    sql`SELECT count, citation FROM disposals WHERE id = ${disposalId}`,
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "retention.disposed",
    actorId: ctx.actor.id,
    channel: "system",
    subjectKind: "meeting",
    subjectId: m.id,
    detail: { disposal_id: disposalId, retention_class: cls, ...done },
  });
}

/** Removes one Meeting's unadded transcript once due; the owner's function decides the rest. */
async function disposeTranscript(ctx: OperationContext, m: MeetingRow): Promise<boolean> {
  const rule = ruleOf(m, "intermediary_transcript");
  const due = transcriptDisposalAt({
    minutesSentAt: m.minutes_sent_at,
    meetingAt: m.starts_at,
    days: rule.days,
  });
  if (due > ctx.now) return false;
  const disposed = await one<{ id: string | null }>(
    ctx.tx,
    sql`SELECT dispose_transcript(${uuidv7()}, ${m.id}, 'intermediary_transcript', ${rule.citation}) AS id`,
  );
  if (disposed?.id) await recordDisposed(ctx, disposed.id, m, "intermediary_transcript");
  return Boolean(disposed?.id);
}

/** Removes a Meeting's notes their writers deleted `days` ago or more, each unless held. */
async function disposeNotes(ctx: OperationContext, m: MeetingRow): Promise<boolean> {
  const rule = ruleOf(m, "personal_notes");
  const before = new Date(ctx.now.getTime() - rule.days * DAY_MS);
  const disposed = await one<{ id: string | null }>(
    ctx.tx,
    sql`SELECT dispose_deleted_notes(${uuidv7()}, ${m.id}, ${before}, 'personal_notes', ${rule.citation}) AS id`,
  );
  if (disposed?.id) await recordDisposed(ctx, disposed.id, m, "personal_notes");
  return Boolean(disposed?.id);
}

export const disposeMaterial = defineJobKind({
  name: DISPOSAL_JOB,
  payload: z.object({}),
  key: (_p, scope) => `${DISPOSAL_JOB}:${dayOf(scope.now)}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  /**
   * A disposal that keeps failing is raised to the records officers: the material of some Meetings
   * was not removed, though every other Meeting's was.
   */
  async failure(ctx) {
    return {
      title: jobFailure.name("Disposal by schedule"),
      what: "remove what its records schedule says has gone past its time",
      ownerActorIds: await holdersOf(ctx.tx, "org.records.manage"),
      projectId: null,
    };
  },
  /**
   * Each Meeting in a transaction of its own (exploratory F12): the records lock is held for one
   * Meeting's removal, so a hold placed meanwhile waits on that one alone, and a Meeting that fails
   * keeps back no other. The job fails after the rest, so the next attempt tries it again.
   */
  async perform(_job, worker) {
    const meetings = await worker.transaction((ctx) => meetingsOf(ctx));
    let failed: unknown;
    for (const m of meetings) {
      await worker
        .transaction(async (ctx) => {
          await disposeTranscript(ctx, m);
          await disposeNotes(ctx, m);
        })
        .catch((error: unknown) => {
          failed ??= error;
        });
    }
    if (failed) throw failed;
  },
});

/**
 * Queues each Organization's disposal for the day, once: run by the worker's maintenance. Answers
 * how many it queued.
 */
export async function startDisposals(
  db: Db,
  now: Date,
  onError: (error: unknown) => void,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
  const key = `${DISPOSAL_JOB}:${dayOf(now)}`;
  const due = await withSession(db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE NOT EXISTS (SELECT 1 FROM jobs j WHERE j.organization_id = o.id AND j.key = ${key}
                              AND j.created_at > now() - ${`${DAY_MS / 1000} seconds`}::interval)`,
    ),
  );
  for (const o of due) {
    if (signal?.aborted) break;
    const scope = { organizationId: o.id, actorId: o.system_actor_id, now };
    await enqueueOncePerDay(db, scope, key, (tx) => disposeMaterial.enqueue(tx, scope, {})).catch(
      onError,
    );
  }
  return due.length;
}
