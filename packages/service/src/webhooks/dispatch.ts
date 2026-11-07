import { privateEventTypes } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { asActor } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { createDelivery, type ThinBody } from "./deliveries.ts";
import { DISPATCH_JOB } from "./dispatch-queue.ts";
import { endWaits } from "./waits.ts";

/**
 * The change feed's reader for webhooks and callbacks (ADR 0011; ADR 0014, sections 2 and 3). A
 * transaction that writes events, in an Organization with a live webhook or a callback on one of
 * their Cases, queues this job; it reads each live webhook's events after its cursor as the
 * webhook's owner, so row-level security keeps to what the owner reads, and each live callback's
 * Case's events as the System. Each becomes a delivery with a thin body, never a row's content
 * (ADR 0015, section 8). A row lock on the webhook or callback serializes two runs, so none is
 * delivered twice; the job is keyed per Organization while it waits (`dispatch-queue.ts`), so a
 * burst of writes queues one run, and a change committed while one runs queues the next.
 */
const BATCH = 200;

/** The event types a callback's waiting system hears of before the end: a state it may act on. */
const interim = new Set([
  "case.requirement_changed",
  "case.reopened",
  "assignment.reassigned",
  "assignment.overdue",
]);

/** Events no webhook hears, "All events" included (`privateEventTypes`). */
const privateEvents = new Set<string>(privateEventTypes);

/** A callback message's thin body: its Case, what happened, and whether the wait goes on. */
export const callbackBody = (
  callback: { id: string; case_id: string; api_version: string },
  message: {
    id: string;
    type: "case_callback.update" | "case_callback.ended" | "case_callback.cancelled";
    at: string;
    eventType: string | null;
    reason?: string;
  },
): ThinBody => ({
  id: message.id,
  type: message.type,
  api_version: callback.api_version,
  created_at: message.at,
  data: {
    callback_id: callback.id,
    case_id: callback.case_id,
    event_type: message.eventType,
    wait: message.type === "case_callback.update" ? "continues" : "ended",
    ...(message.reason ? { reason: message.reason } : {}),
  },
});

interface WebhookRow {
  id: string;
  owner_actor_id: string;
  installation_id: string | null;
  events: string[];
  api_version: string;
  cursor: number;
}

interface EventRow {
  /** A logged try at a delivery, which says only that a webhook's log changed. */
  delivery_try: boolean;
  id: string;
  sequence: number;
  type: string;
  subject_id: string;
  project_id: string | null;
  case_id: string | null;
  occurred_at: Date;
}

/** A webhook message's thin body: the event's id and type, the API version, when, and ids. */
const webhookBody = (e: EventRow, apiVersion: string): ThinBody => ({
  id: e.id,
  type: e.type,
  api_version: apiVersion,
  created_at: e.occurred_at.toISOString(),
  data: { subject_id: e.subject_id, project_id: e.project_id, case_id: e.case_id },
});

/**
 * Whether a webhook hears an event its owner reads, but a logged try, which would make a try of its
 * own for ever: a Member's, every one; an App's, only those of
 * its Projects' rows and its own Installation's changes, never the Organization's membership, roles,
 * or other Apps, which no Scope grants an App (static review B4).
 */
const hears = (hook: Pick<WebhookRow, "installation_id">, e: EventRow) =>
  !e.delivery_try &&
  (hook.installation_id === null ||
    e.project_id !== null ||
    (e.type === "installation.changed" && e.subject_id === hook.installation_id));

/**
 * Reads one webhook's next events as its owner and makes their deliveries; answers how many it
 * read. The newest event is read first, as the System, and the owner reads up to it, so the cursor
 * can move past every event the owner may not read without passing one committed meanwhile.
 */
async function dispatchWebhook(ctx: OperationContext, webhookId: string): Promise<number> {
  const hook = await one<WebhookRow>(
    ctx.tx,
    sql`SELECT id, owner_actor_id, installation_id, events, api_version, cursor::int AS cursor FROM webhooks
         WHERE id = ${webhookId} AND status = 'active' AND deleted_at IS NULL FOR UPDATE`,
  );
  if (!hook) return 0;
  const organizationId = ctx.session.organizationId;
  const newest = await one<{ sequence: number }>(
    ctx.tx,
    sql`SELECT COALESCE(max(sequence), 0)::int AS sequence FROM events WHERE organization_id = ${organizationId}`,
  );
  const upTo = newest?.sequence ?? hook.cursor;
  const read = await asActor(ctx.tx, hook.owner_actor_id, (inner) =>
    rows<EventRow>(
      inner,
      sql`SELECT id, sequence::int AS sequence, type, subject_id, project_id, case_id, occurred_at,
                 (type = 'webhook.changed' AND payload ? 'delivery_id') AS delivery_try FROM events
           WHERE organization_id = ${organizationId} AND sequence > ${hook.cursor} AND sequence <= ${upTo}
           ORDER BY sequence LIMIT ${BATCH}`,
    ),
  );
  const scope = scopeOf(ctx);
  // A person's own Drafts' events reach only their pages, never a Webhook (ADR 0013, section 4),
  // nor do a meeting's, whose words are its attendees' (ADR 0018, section 7), nor any other
  // private event, even to a webhook that asked for every event.
  for (const e of read)
    if (
      !privateEvents.has(e.type) &&
      (hook.events.length === 0 || hook.events.includes(e.type)) &&
      hears(hook, e)
    )
      await createDelivery(
        ctx.tx,
        scope,
        { webhookId: hook.id },
        {
          eventId: e.id,
          body: webhookBody(e, hook.api_version),
        },
      );
  const cursor = read.length === BATCH ? (read.at(-1)?.sequence ?? hook.cursor) : upTo;
  if (cursor > hook.cursor)
    await ctx.tx.execute(sql`UPDATE webhooks SET cursor = ${cursor} WHERE id = ${hook.id}`);
  return read.length;
}

interface CallbackRow {
  id: string;
  case_id: string;
  cursor: number;
  api_version: string;
}

/**
 * Reads one callback's Case's next events and tells its waiting system; ends it at the Case's end.
 * Answers how many events it read, or 0 once the wait is over. A wait past its expiry is ended by
 * the worker's maintenance (`endExpiredWaits`), so it hears nothing more here.
 */
async function dispatchCallback(ctx: OperationContext, callbackId: string): Promise<number> {
  const callback = await one<CallbackRow>(
    ctx.tx,
    sql`SELECT c.id, c.case_id, c.cursor::int AS cursor, i.api_version
          FROM case_callbacks c JOIN installations i ON i.id = c.installation_id
         WHERE c.id = ${callbackId} AND c.ended_at IS NULL AND c.expires_at > ${ctx.now} FOR UPDATE OF c`,
  );
  if (!callback) return 0;
  // The start's own events commit in the callback's own transaction: it hears what happens after,
  // told apart by the transaction that wrote each row.
  const read = await rows<{
    id: string;
    sequence: number;
    type: string;
    occurred_at: Date;
    own: boolean;
  }>(
    ctx.tx,
    sql`SELECT e.id, e.sequence::int AS sequence, e.type, e.occurred_at,
               e.xmin::text = (SELECT c.xmin::text FROM case_callbacks c WHERE c.id = ${callback.id}) AS own
          FROM events e
         WHERE e.case_id = ${callback.case_id} AND e.sequence > ${callback.cursor} ORDER BY e.sequence LIMIT ${BATCH}`,
  );
  const after = read.filter((e) => !e.own);
  const scope = scopeOf(ctx);
  for (const e of after) {
    const ended = e.type === "case.ended";
    if (!ended && !interim.has(e.type)) continue;
    await createDelivery(
      ctx.tx,
      scope,
      { caseCallbackId: callback.id },
      {
        eventId: e.id,
        body: callbackBody(callback, {
          id: e.id,
          type: ended ? "case_callback.ended" : "case_callback.update",
          at: e.occurred_at.toISOString(),
          eventType: e.type,
        }),
      },
    );
    if (ended) {
      // The final outcome is posted once; then OfRecord forgets the URL (ADR 0014, section 3).
      await ctx.tx.execute(
        sql`UPDATE case_callbacks SET cursor = ${e.sequence} WHERE id = ${callback.id}`,
      );
      await endWaits(ctx.tx, sql`id = ${callback.id}`, "case_ended", ctx.now);
      return 0;
    }
  }
  const last = read.at(-1)?.sequence;
  if (last !== undefined)
    await ctx.tx.execute(sql`UPDATE case_callbacks SET cursor = ${last} WHERE id = ${callback.id}`);
  return read.length;
}

export const dispatch = defineJobKind({
  name: DISPATCH_JOB,
  failure: null,
  quiet: "The next event queues the dispatch again, and each cursor stays where it stopped.",
  payload: z.object({}),
  maxAttempts: 3,
  leaseSeconds: 120,
  async perform(_job, worker) {
    const live = await worker.transaction(async (ctx) => ({
      webhooks: await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM webhooks WHERE status = 'active' AND deleted_at IS NULL ORDER BY id`,
      ),
      // Only the waits whose Case has an event after their cursor have anything to read.
      callbacks: await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT c.id FROM case_callbacks c
             WHERE c.ended_at IS NULL AND c.expires_at > ${ctx.now}
               AND EXISTS (SELECT 1 FROM events e WHERE e.case_id = c.case_id AND e.sequence > c.cursor)
             ORDER BY c.id`,
      ),
    }));
    // A webhook or a wait far behind is read a batch at a time, each in a transaction of its own.
    for (const hook of live.webhooks)
      while ((await worker.transaction((ctx) => dispatchWebhook(ctx, hook.id))) === BATCH);
    for (const callback of live.callbacks)
      while ((await worker.transaction((ctx) => dispatchCallback(ctx, callback.id))) === BATCH);
  },
});
