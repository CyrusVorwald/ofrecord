import { wallTime } from "@ofrecord/schemas/wall-time";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { inSavepoint } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { reportedZone } from "../zones.ts";
import {
  createNotice,
  type DropReason,
  dropNotices,
  type NoticeRow,
  noticeColumns,
  noticeKey,
  noticeStanding,
} from "./index.ts";
import { modesOf, SUMMARY_HOUR, UNKNOWN_TIME_ZONE } from "./preferences.ts";

/** A Member's zone, said once when this runtime does not know it (wave 5 fix phase, N6). */
const summaryZone = (zone: string) =>
  reportedZone(
    zone,
    "digest.zone_unknown",
    "This runtime does not know a member's time zone, so their summary is timed in UTC.",
  );

/**
 * The daily summary (docs/api-surface.md, Notices), as Linear and GitHub send one for what a person
 * chose not to hear of at once. A job runs for each hour's slot in each Organization, keyed by the
 * slot as the source check is keyed by its slot, and schedules the next slot; the worker's
 * maintenance starts the chain where none is waiting. The slot's run serves the Members with held
 * notices whose own clock reads 08:xx at the slot, however late it runs, as graphile-worker's cron
 * payload carries the instant it was due, and gives each of them a job of their own, as Discourse
 * enqueues one digest per user, so one Member's summary that fails holds back no one else's.
 *
 * That job makes one `digest` notice for the Member's day, keyed by the day, which the held notices
 * it tells of are dropped into (`digested`); one already read, deleted, or turned off since is
 * dropped with its own reason. That notice key is what allows one summary a day: a job's key holds
 * only while it waits, so a slot run again, or a late chain catching up, finds the day's key taken
 * and leaves anything held since for the next day's.
 */
export const SEND_DIGESTS_JOB = "send-digests";
const SEND_DIGEST_JOB = "send-digest";
const SEND_DIGEST_ATTEMPTS = 3;
const HOUR_MS = 3_600_000;

/** The start of the hour `at` is in: the slot it falls in. */
const slotAt = (at: Date): Date => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);

/** The start of the hour after `now`. */
export const nextDigestSlot = (now: Date): Date => new Date(slotAt(now).getTime() + HOUR_MS);

/** Enqueues the run of `slot` for the scope's Organization; one per slot, however often asked. */
const scheduleDigests = (tx: Tx, scope: Scope, slot: Date) =>
  sendDigests.enqueue(tx, scope, { slot: slot.toISOString() }, { runAt: slot });

/**
 * Starts the hourly run in each Organization that has none waiting, as its System Actor, from the
 * worker's maintenance: a new Organization's first, or a chain a failed run broke. It starts at the
 * hour now is in, so whoever's 08:00 hour that is still has their summary late rather than a day
 * late; the day's notice key keeps it to one. Answers how many it started; one that fails goes to
 * `onError` and is tried again at the next maintenance.
 */
export async function startDigests(
  deps: Pick<ServiceDeps, "db">,
  now: Date,
  onError: (error: unknown) => void,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
  const idle = await withSession(deps.db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE NOT EXISTS (SELECT 1 FROM jobs j WHERE j.organization_id = o.id
                               AND j.kind = ${SEND_DIGESTS_JOB} AND j.completed_at IS NULL)
           ORDER BY o.id`,
    ),
  );
  for (const o of idle) {
    if (signal?.aborted) break;
    const scope = { organizationId: o.id, actorId: o.system_actor_id, now };
    await withSession(deps.db, scope, (tx) => scheduleDigests(tx, scope, slotAt(now))).catch(
      onError,
    );
  }
  return idle.length;
}

/**
 * The hour and the date at `now` on the clock of `zone`, read by the schemas' wall-clock rule the
 * engine's calendar reads; UTC for none, and for one the runtime does not know, which is said.
 */
export function clockIn(now: Date, zone: string | null): { hour: number; day: string } {
  const wall = new Date(wallTime(now, zone ? summaryZone(zone) : UNKNOWN_TIME_ZONE));
  return { hour: wall.getUTCHours(), day: wall.toISOString().slice(0, 10) };
}

/**
 * Why a held notice no longer belongs in the summary, as its own send would find; null when it does.
 * On a summary's last try, a notice that cannot be read is `unreadable`: read in a savepoint, so its
 * failure leaves the transaction whole for the rest.
 */
async function heldDrop(
  ctx: OperationContext,
  notice: NoticeRow,
  lastTry: boolean,
): Promise<DropReason | "unreadable" | null> {
  const read = lastTry
    ? await inSavepoint(ctx, (inner) => noticeStanding(inner, notice)).catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            event: "digest.notice_unreadable",
            notification_id: notice.id,
            message: "A held notice could not be read, so the summary was sent without it.",
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        return "unreadable" as const;
      })
    : await noticeStanding(ctx, notice);
  if (read === "unreadable") return read;
  return read && "drop" in read ? read.drop : null;
}

/**
 * The Member's summary for `day`, of the notices they hold, each locked so a send cannot race it.
 * A notice that cannot be read fails the try, so a passing failure clears on the next; on the last
 * try it is left out and still held, and the rest are sent. Dropping it would need a reason no row
 * has and would lose a notice that may read tomorrow; held, it is in the next summary once it reads,
 * is logged each day it does not, and never costs the person the rest of their summary.
 */
async function digestFor(
  ctx: OperationContext,
  { actorId, day, zone, lastTry }: { actorId: string; day: string; zone: string; lastTry: boolean },
) {
  const held = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT ${noticeColumns} FROM notifications
         WHERE actor_id = ${actorId} AND held AND sent_at IS NULL AND dropped_at IS NULL
         ORDER BY created_at, id FOR UPDATE`,
  );
  const modeOf = await modesOf(
    ctx.tx,
    scopeOf(ctx),
    held.map((n) => ({ ...n, actorId })),
  );
  const kept: string[] = [];
  const dropped = new Map<DropReason, string[]>();
  for (const notice of held) {
    const reason =
      modeOf(actorId, notice.kind) === "off" ? "preference" : await heldDrop(ctx, notice, lastTry);
    if (reason === "unreadable") continue;
    if (reason) dropped.set(reason, [...(dropped.get(reason) ?? []), notice.id]);
    else kept.push(notice.id);
  }
  for (const [reason, ids] of dropped) await dropNotices(ctx, ids, reason);
  if (kept.length === 0) return;
  const digest = await createNotice(ctx.tx, scopeOf(ctx), {
    kind: "digest",
    key: noticeKey.digest(actorId, day),
    actorId,
    projectId: null,
    caseId: null,
    assignmentId: null,
    detail: { notification_ids: kept, day, time_zone: zone },
  });
  // Today's went already: these wait for tomorrow's.
  if (digest) await dropNotices(ctx, kept, "digested");
}

/** One Member's summary for their day, in a transaction and with attempts of its own. */
export const sendDigest = defineJobKind({
  name: SEND_DIGEST_JOB,
  failure: null,
  quiet:
    "One person's summary that fails leaves their notices held for the next day's: telling an admin by mail would be mail about mail.",
  payload: z.object({ actor_id: z.string(), day: z.string(), time_zone: z.string() }),
  key: (p) => `${SEND_DIGEST_JOB}:${p.actor_id}:${p.day}`,
  maxAttempts: SEND_DIGEST_ATTEMPTS,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const p = job.payload;
    const lastTry = job.attempts >= SEND_DIGEST_ATTEMPTS;
    await digestFor(ctx, { actorId: p.actor_id, day: p.day, zone: p.time_zone, lastTry });
  },
});

/**
 * The hour that `slot` names, to the hour: the one given, or, for a run asked with none (the browser tests'
 * `sendSummariesNow`, apps/web/e2e/support/notices.ts, which keys its own run), the hour it runs in.
 * Those tests time it in whole-hour `Etc/GMT` zones and wait out minutes 58 and 59, so the hour it
 * runs in is the hour they mean. The slot is read from the payload, never the job's `run_at`, which
 * a retry's wait moves on (queue.ts).
 */
const slotOf = (payload: { slot?: string | undefined }, now: Date): Date =>
  slotAt(payload.slot ? new Date(payload.slot) : now);

export const sendDigests = defineJobKind({
  name: SEND_DIGESTS_JOB,
  failure: null,
  quiet:
    "Maintenance starts the hourly run again where none waits: telling an admin by mail would be mail about mail.",
  payload: z.object({ slot: z.iso.datetime().exactOptional() }),
  /** One per slot while it waits: the slot given, else the hour the run was asked in. */
  key: (payload, scope) => `${SEND_DIGESTS_JOB}:${slotOf(payload, scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  /**
   * Schedules the next slot and a job for each Member whose summary hour the slot is, in one
   * transaction, so a retry follows only a rollback and the next slot is queued only by this
   * slot's run. A late run schedules a slot already due, so the chain catches up slot by slot.
   */
  async handler(ctx, job) {
    const slot = slotOf(job.payload, ctx.now);
    await scheduleDigests(ctx.tx, scopeOf(ctx), new Date(slot.getTime() + HOUR_MS));
    const waiting = await rows<{ actor_id: string; time_zone: string | null }>(
      ctx.tx,
      sql`SELECT DISTINCT n.actor_id, m.time_zone
            FROM notifications n LEFT JOIN members m ON m.actor_id = n.actor_id
           WHERE n.held AND n.sent_at IS NULL AND n.dropped_at IS NULL
           ORDER BY n.actor_id`,
    );
    const due = waiting.flatMap(({ actor_id, time_zone }) => {
      const local = clockIn(slot, time_zone);
      return local.hour === SUMMARY_HOUR
        ? [{ actor_id, day: local.day, time_zone: time_zone ?? UNKNOWN_TIME_ZONE }]
        : [];
    });
    await sendDigest.enqueueAll(ctx.tx, scopeOf(ctx), due);
  },
});
