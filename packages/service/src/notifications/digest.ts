import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import {
  caseNoticeContent,
  createNotice,
  type DropReason,
  managerDrop,
  type NoticeRow,
  noticeKey,
} from "./index.ts";
import { modesOf, SUMMARY_HOUR, UNKNOWN_TIME_ZONE } from "./preferences.ts";

/**
 * The daily summary (docs/api-surface.md, Notices), as Linear and GitHub send one for what a person
 * chose not to hear of at once. A job runs each hour for each Organization, keyed by its hour as the
 * source check is keyed by its slot, and schedules the next; the worker's maintenance starts the
 * chain where none is waiting. Each Member with held notices whose own clock reads 08:xx gets one
 * `digest` notice for the day, keyed by the day, which the held notices it tells of are dropped
 * into (`digested`); one already read, deleted, or turned off since is dropped with its own reason.
 * A second run in the same hour finds the day's key taken and leaves anything held since for the
 * next day's.
 */
export const SEND_DIGESTS_JOB = "send-digests";
const HOUR_MS = 3_600_000;

/** The start of the hour after `now`. */
export const nextDigestSlot = (now: Date): Date =>
  new Date((Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS);

/** Enqueues the next hour's run for the scope's Organization; one per hour, however often asked. */
const scheduleDigests = (tx: Tx, scope: Scope) =>
  sendDigests.enqueue(tx, scope, {}, { runAt: nextDigestSlot(scope.now) });

/**
 * Starts the hourly run in each Organization that has none waiting, as its System Actor, from the
 * worker's maintenance: a new Organization's first, or a chain a failed run broke. Answers how many
 * it started; one that fails goes to `onError` and is tried again at the next maintenance.
 */
export async function startDigests(
  deps: Pick<ServiceDeps, "db">,
  now: Date,
  onError: (error: unknown) => void,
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
    const scope = { organizationId: o.id, actorId: o.system_actor_id, now };
    await withSession(deps.db, scope, (tx) => scheduleDigests(tx, scope)).catch(onError);
  }
  return idle.length;
}

const zoneFormat = (zone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });

/** The hour and the date at `now` on the clock of `zone`, UTC for none or one the runtime does not know. */
export function localTime(now: Date, zone: string | null): { hour: number; day: string } {
  let format: Intl.DateTimeFormat;
  try {
    format = zoneFormat(zone ?? UNKNOWN_TIME_ZONE);
  } catch {
    format = zoneFormat(UNKNOWN_TIME_ZONE);
  }
  const part = Object.fromEntries(format.formatToParts(now).map((p) => [p.type, p.value]));
  return { hour: Number(part.hour), day: `${part.year}-${part.month}-${part.day}` };
}

/** Why a held notice no longer belongs in the summary, as its own send would find; null when it does. */
async function heldDrop(ctx: OperationContext, notice: NoticeRow): Promise<DropReason | null> {
  if (notice.kind === "checks_ceiling_raised")
    return (await managerDrop(ctx, notice))?.drop ?? null;
  const read = await caseNoticeContent(ctx, notice);
  return read && "drop" in read ? read.drop : null;
}

const dropAs = (ctx: OperationContext, ids: string[], reason: DropReason) =>
  ids.length === 0
    ? Promise.resolve()
    : ctx.tx.execute(
        sql`UPDATE notifications SET dropped_at = ${ctx.now}, drop_reason = ${reason} WHERE id = ANY(${uuidArray(ids)})`,
      );

/** The Member's summary for `day`, of the notices they hold, each locked so a send cannot race it. */
async function digestFor(ctx: OperationContext, actorId: string, day: string, zone: string) {
  const held = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT id, project_id, case_id, assignment_id, actor_id, kind, sent_at, dropped_at, detail
          FROM notifications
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
      modeOf(actorId, notice.kind) === "off" ? "preference" : await heldDrop(ctx, notice);
    if (reason) dropped.set(reason, [...(dropped.get(reason) ?? []), notice.id]);
    else kept.push(notice.id);
  }
  for (const [reason, ids] of dropped) await dropAs(ctx, ids, reason);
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
  if (digest) await dropAs(ctx, kept, "digested");
}

export const sendDigests = defineJobKind({
  name: SEND_DIGESTS_JOB,
  payload: z.object({}),
  /** One per hour, however often it is asked. */
  key: (_payload, scope) => `${SEND_DIGESTS_JOB}:${nextDigestSlot(scope.now).toISOString()}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx) {
    await scheduleDigests(ctx.tx, scopeOf(ctx));
    const waiting = await rows<{ actor_id: string; time_zone: string | null }>(
      ctx.tx,
      sql`SELECT DISTINCT n.actor_id, m.time_zone
            FROM notifications n LEFT JOIN members m ON m.actor_id = n.actor_id
           WHERE n.held AND n.sent_at IS NULL AND n.dropped_at IS NULL
           ORDER BY n.actor_id`,
    );
    for (const { actor_id, time_zone } of waiting) {
      const local = localTime(ctx.now, time_zone);
      if (local.hour !== SUMMARY_HOUR) continue;
      await digestFor(ctx, actor_id, local.day, time_zone ?? UNKNOWN_TIME_ZONE);
    }
  },
});
