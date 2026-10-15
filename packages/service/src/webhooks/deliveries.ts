import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { defineJobKind } from "../jobs/define.ts";
import { raiseFailedJob } from "../notifications/raise.ts";
import { holdersOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { openCallbackUrl } from "./callback-url.ts";
import { appHostsOf, hostRefusal } from "./hosts.ts";
import { post, type Sent } from "./send.ts";
import { secretsInForce, signedHeaders } from "./signing.ts";

/**
 * Sending a delivery (ADR 0014, section 2; docs/api-surface.md, Apps, webhooks, and chat): one job
 * per try, each try written to the delivery's log, which never changes. A 2xx answer delivers it;
 * anything else is tried again on the schedule below, spread by up to a tenth and never sooner than
 * a `Retry-After` asks, about three days in all, as Stripe retries. The last failure fails the
 * delivery and disables its webhook, and its owner is told through the raised-failure path, so
 * nothing is silently undeliverable. A receiver that answers 410 Gone says it wants no more: a
 * callback's wait ends there, and a webhook is turned off and its owner told (Standard Webhooks).
 */
export const DELIVER_JOB = "webhook-deliver";

/** Minutes after each failed try before the next: 12 tries over about three days. */
export const RETRY_MINUTES = [1, 5, 30, 120, 300, 600, 600, 600, 600, 720, 720] as const;

/** A thin body (ADR 0015, section 8): the event's id and type, the API version, when, and ids. */
export interface ThinBody {
  id: string;
  type: string;
  api_version: string;
  created_at: string;
  data: Record<string, string | null>;
}

/** Inserts a delivery and its first try, now, in the caller's transaction. */
export async function createDelivery(
  tx: Tx,
  scope: Scope,
  target: { webhookId: string } | { caseCallbackId: string },
  message: { eventId: string | null; body: ThinBody },
): Promise<string> {
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO webhook_deliveries (id, organization_id, webhook_id, case_callback_id, event_id, event_type, body,
          next_attempt_at, created_at, updated_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${"webhookId" in target ? target.webhookId : null},
          ${"caseCallbackId" in target ? target.caseCallbackId : null}, ${message.eventId}, ${message.body.type},
          ${jsonb(message.body)}, ${scope.now}, ${scope.now}, ${scope.now}, ${scope.actorId})`,
  );
  await deliver.enqueue(tx, scope, { delivery_id: id });
  return id;
}

/** Who signs a delivery: the webhook, or the Installation whose callback it is. */
type Signer =
  | { webhookId: string; installationId?: undefined }
  | { installationId: string; webhookId?: undefined };

interface Target {
  delivery_id: string;
  status: string;
  attempts: number;
  body: ThinBody;
  /** Where it goes; for a callback, opened from its sealed address, or null once forgotten. */
  url: string | null;
  /** The address the log keeps: a callback's without its query (callback-url.ts). */
  shown: string;
  owner: Signer;
  /** Whether the target still takes messages: the webhook active, the callback live. */
  live: boolean;
  /** A callback's, which a 410 ends; null for a webhook's. */
  case_callback_id: string | null;
  webhook_id: string | null;
  owner_actor_id: string | null;
  /** The App whose webhook or callback it is, whose approved hosts bound where it may go. */
  installation_id: string | null;
}

/** The delivery with where it goes and who signs it, as the System reads it. */
async function targetOf(ctx: OperationContext, deliveryId: string): Promise<Target | undefined> {
  const found = await one<{
    id: string;
    status: string;
    attempts: number;
    body: ThinBody;
    webhook_id: string | null;
    case_callback_id: string | null;
    webhook_url: string | null;
    webhook_live: boolean | null;
    owner_actor_id: string | null;
    webhook_installation_id: string | null;
    callback_url: string | null;
    callback_sealed: string | null;
    callback_live: boolean | null;
    installation_id: string | null;
  }>(
    ctx.tx,
    sql`SELECT d.id, d.status, d.attempts, d.body, d.webhook_id, d.case_callback_id,
               w.url AS webhook_url, (w.status = 'active' AND w.deleted_at IS NULL) AS webhook_live, w.owner_actor_id,
               w.installation_id AS webhook_installation_id,
               c.url AS callback_url, c.url_sealed AS callback_sealed, c.installation_id,
               (c.ended_at IS NULL AND c.expires_at > ${ctx.now}) OR d.body->>'type' IN ('case_callback.ended', 'case_callback.cancelled') AS callback_live
          FROM webhook_deliveries d
          LEFT JOIN webhooks w ON w.id = d.webhook_id
          LEFT JOIN case_callbacks c ON c.id = d.case_callback_id
         WHERE d.id = ${deliveryId}`,
  );
  if (!found) return undefined;
  const webhook = found.webhook_id !== null;
  const callbackUrl =
    !webhook && found.callback_sealed
      ? await openCallbackUrl(
          ctx.ports.kms,
          found.case_callback_id as string,
          found.callback_sealed,
        )
      : null;
  return {
    delivery_id: found.id,
    status: found.status,
    attempts: found.attempts,
    body: found.body,
    url: webhook ? found.webhook_url : callbackUrl,
    shown: (webhook ? found.webhook_url : found.callback_url) ?? "",
    owner: webhook
      ? { webhookId: found.webhook_id as string }
      : { installationId: found.installation_id as string },
    live: Boolean(webhook ? found.webhook_live : found.callback_live),
    case_callback_id: found.case_callback_id,
    webhook_id: found.webhook_id,
    owner_actor_id: found.owner_actor_id,
    installation_id: webhook ? found.webhook_installation_id : found.installation_id,
  };
}

/** The headers a log keeps of a try: everything sent, the signatures shortened, never a secret. */
const loggedHeaders = (headers: Record<string, string>): Record<string, string> => ({
  ...headers,
  "content-type": "application/json",
  "webhook-signature": (headers["webhook-signature"] ?? "")
    .split(" ")
    .map((s) => `${s.slice(0, 12)}…`)
    .join(" "),
});

/**
 * Writes one try to the log, and says the webhook changed so an open log shows it (exploratory
 * X-S9: a try sent again by hand runs in a job after the write returned); answers its number.
 */
async function logAttempt(
  ctx: OperationContext,
  target: Target,
  sent: Sent,
  request: { headers: Record<string, string>; manualBy: string | null; at: Date },
): Promise<number> {
  // Numbered under the delivery's row lock, from the tries logged, so two tries settling at once
  // each log theirs (dynamic DT-2).
  await ctx.tx.execute(
    sql`SELECT id FROM webhook_deliveries WHERE id = ${target.delivery_id} FOR UPDATE`,
  );
  const last = await one<{ n: number }>(
    ctx.tx,
    sql`SELECT COALESCE(max(number), 0)::int AS n FROM webhook_delivery_attempts WHERE delivery_id = ${target.delivery_id}`,
  );
  const number = (last?.n ?? target.attempts) + 1;
  await ctx.tx.execute(
    sql`INSERT INTO webhook_delivery_attempts (id, organization_id, delivery_id, number, requested_by_actor_id, url, request_headers,
          status_code, response_body, response_headers, error, duration_ms, attempted_at, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${target.delivery_id}, ${number}, ${request.manualBy}, ${target.shown},
          ${jsonb(loggedHeaders(request.headers))}, ${sent.status}, ${sent.body}, ${jsonb(sent.headers)}, ${sent.error},
          ${sent.durationMs}, ${request.at}, ${ctx.now}, ${ctx.actor.id})`,
  );
  // Marked as a try's, which no webhook is sent, or each try would make another (dispatch.ts).
  if (target.webhook_id)
    ctx.emit([
      {
        type: "webhook.changed",
        subjectId: target.webhook_id,
        projectId: null,
        payload: { delivery_id: target.delivery_id },
      },
    ]);
  return number;
}

const succeeded = (sent: Sent) => sent.status !== null && sent.status >= 200 && sent.status < 300;

/** The longest a receiver's `Retry-After` may hold a try back: a day. */
const MAX_RETRY_AFTER_MS = 24 * 3_600_000;

/** A `Retry-After` header's wait in milliseconds, as seconds or an HTTP date, or 0 (RFC 9110, 10.2.3). */
export function retryAfterMs(value: string | undefined, now: Date): number {
  if (!value) return 0;
  const seconds = /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) * 1000 : null;
  const ms = seconds ?? Date.parse(value) - now.getTime();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : 0;
}

/**
 * When the next try goes, after `tries` the schedule made: the schedule's wait spread by up to a
 * tenth either way, so receivers failing together are not tried again in step, and never sooner
 * than a 429 or 503's `Retry-After` asks (Standard Webhooks, `spec/standard-webhooks.md`); null
 * when the schedule has no more.
 */
export function nextTryAt(
  tries: number,
  sent: Pick<Sent, "status" | "headers">,
  now: Date,
  random: () => number = Math.random,
): Date | null {
  const minutes = RETRY_MINUTES[tries - 1];
  if (minutes === undefined) return null;
  const spread = minutes * 60_000 * (0.9 + 0.2 * random());
  const asked =
    sent.status === 429 || sent.status === 503 ? retryAfterMs(sent.headers["retry-after"], now) : 0;
  return new Date(now.getTime() + Math.max(spread, asked));
}

/** How many tries the schedule made, those sent again by hand left out. */
async function automaticTries(tx: Tx, deliveryId: string): Promise<number> {
  const found = await one<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM webhook_delivery_attempts WHERE delivery_id = ${deliveryId} AND requested_by_actor_id IS NULL`,
  );
  return found?.n ?? 0;
}

/** Ends a delivery: delivered, or cancelled when its receiver said the target is gone. */
async function close(
  ctx: OperationContext,
  target: Target,
  number: number,
  delivered: boolean,
): Promise<void> {
  await ctx.tx.execute(
    sql`UPDATE webhook_deliveries SET status = ${delivered ? "delivered" : "cancelled"},
          delivered_at = ${delivered ? ctx.now : null}, attempts = ${number}, next_attempt_at = NULL
         WHERE id = ${target.delivery_id}`,
  );
}

/**
 * Forgets a callback's address once its wait is over and none of its messages waits to be sent,
 * as ADR 0014 says OfRecord does after the final message (static review B8).
 */
async function forgetIfDone(ctx: OperationContext, target: Target): Promise<void> {
  if (!target.case_callback_id) return;
  await ctx.tx.execute(
    sql`UPDATE case_callbacks SET url_sealed = NULL
         WHERE id = ${target.case_callback_id} AND ended_at IS NOT NULL AND url_sealed IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM webhook_deliveries WHERE case_callback_id = ${target.case_callback_id} AND status = 'pending')`,
  );
}

/**
 * Settles a delivery after a try: delivered; ended by its receiver's 410 Gone, which ends a
 * callback's wait and turns a webhook off (Standard Webhooks: disable the endpoint); tried again on
 * the schedule; or failed. A try by hand that fails leaves the delivery as it stood and its
 * schedule unmoved.
 */
async function settle(
  ctx: OperationContext,
  target: Target,
  sent: Sent,
  number: number,
  manual: boolean,
): Promise<void> {
  if (succeeded(sent) || sent.status === 410) {
    await close(ctx, target, number, succeeded(sent));
    if (sent.status === 410 && target.case_callback_id)
      await ctx.tx.execute(
        sql`UPDATE case_callbacks SET ended_at = ${ctx.now}, end_reason = 'receiver_ended'
             WHERE id = ${target.case_callback_id} AND ended_at IS NULL`,
      );
    if (sent.status === 410 && target.webhook_id)
      await turnOff(ctx, target, number, "receiver_gone");
    return forgetIfDone(ctx, target);
  }
  if (manual) {
    await ctx.tx.execute(
      sql`UPDATE webhook_deliveries SET attempts = ${number} WHERE id = ${target.delivery_id}`,
    );
    return;
  }
  const next = nextTryAt(await automaticTries(ctx.tx, target.delivery_id), sent, ctx.now);
  if (next) {
    await ctx.tx.execute(
      sql`UPDATE webhook_deliveries SET attempts = ${number}, next_attempt_at = ${next} WHERE id = ${target.delivery_id}`,
    );
    await deliver.enqueue(
      ctx.tx,
      scopeOf(ctx),
      { delivery_id: target.delivery_id },
      { runAt: next },
    );
    return;
  }
  await ctx.tx.execute(
    sql`UPDATE webhook_deliveries SET status = 'failed', attempts = ${number}, next_attempt_at = NULL
         WHERE id = ${target.delivery_id}`,
  );
  if (target.webhook_id) await turnOff(ctx, target, number, "failing");
  await forgetIfDone(ctx, target);
}

/**
 * Who hears a webhook was turned off: the administrator who installed its App, or its owner; and
 * when neither is an active Member any more, the Organization's administrators, so no one is
 * left untold (static review B14).
 */
async function toldOfTurnOff(ctx: OperationContext, webhookId: string): Promise<string[]> {
  const owner = await one<{ owner_actor_id: string; installed_by: string | null }>(
    ctx.tx,
    sql`SELECT w.owner_actor_id, i.created_by_actor_id AS installed_by
          FROM webhooks w LEFT JOIN installations i ON i.id = w.installation_id WHERE w.id = ${webhookId}`,
  );
  const first = owner?.installed_by ?? owner?.owner_actor_id;
  const active = first
    ? await one(ctx.tx, sql`SELECT 1 FROM members WHERE actor_id = ${first} AND status = 'active'`)
    : undefined;
  return active && first ? [first] : holdersOf(ctx.tx, "org.manage");
}

/** What turning a webhook off says, by why. */
const turnedOffWhy = { failing: "failing", receiver_gone: "receiver_gone" } as const;

/**
 * Turns a webhook off, after a delivery failed for three days or its receiver answered 410 Gone,
 * cancels what waited to be tried, and tells its owner, or for an App's the administrator who
 * installed it, as a job that ran out of tries is told (notifications/raise.ts).
 */
async function turnOff(
  ctx: OperationContext,
  target: Target,
  tries: number,
  reason: keyof typeof turnedOffWhy,
): Promise<void> {
  const webhookId = target.webhook_id as string;
  await ctx.tx.execute(
    sql`UPDATE webhooks SET status = 'disabled', disabled_reason = ${turnedOffWhy[reason]}, disabled_at = ${ctx.now}
         WHERE id = ${webhookId} AND status = 'active'`,
  );
  await ctx.tx.execute(
    sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
         WHERE webhook_id = ${webhookId} AND status = 'pending'`,
  );
  const auditEventId = await audit(ctx.tx, scopeOf(ctx), {
    kind: "webhook.disabled",
    actorId: null,
    channel: "system",
    subjectKind: "webhook",
    subjectId: webhookId,
    detail: { reason, delivery_id: target.delivery_id, attempts: tries },
  });
  ctx.emit([{ type: "webhook.changed", subjectId: webhookId, projectId: null, payload: {} }]);
  const host = URL.canParse(target.shown) ? new URL(target.shown).host : target.shown;
  await raiseFailedJob(ctx, {
    job: { id: target.delivery_id, kind: DELIVER_JOB, attempts: tries },
    auditEventId,
    subject: {
      title: `Webhook turned off: ${host}`,
      what: `send events to ${host}`,
      ownerActorIds: await toldOfTurnOff(ctx, webhookId),
      projectId: null,
    },
  });
}

/** Why a try may not go at all: an App's host no longer approved, or a callback's address forgotten. */
async function stopped(ctx: OperationContext, target: Target): Promise<string | null> {
  if (target.url === null) return "OfRecord no longer holds this address.";
  if (!target.installation_id) return null;
  const app = await appHostsOf(ctx.tx, target.installation_id);
  return app ? hostRefusal(app, target.url) : null;
}

/** Logs a try that could not go and cancels the delivery, which no later try would change. */
async function refuseTry(
  ctx: OperationContext,
  target: Target,
  error: string,
  manualBy: string | null,
): Promise<void> {
  const sent: Sent = { status: null, headers: {}, body: null, error, durationMs: 0 };
  const number = await logAttempt(ctx, target, sent, { headers: {}, manualBy, at: ctx.now });
  await close(ctx, target, number, false);
  await forgetIfDone(ctx, target);
}

type Prepared = {
  target: Target;
  url: string;
  body: string;
  headers: Record<string, string>;
  at: Date;
};

/**
 * One try at a delivery: read where it goes, sign it with every secret in force, send it with no
 * transaction open, log the try, and settle. A target no longer live cancels a pending delivery,
 * since a deleted or turned off webhook sends nothing more; a delivery sent again by hand is tried
 * whatever its standing. An App's try to a host it is no longer approved for is logged and not sent.
 */
async function attempt(
  worker: Parameters<NonNullable<(typeof deliver)["perform"]>>[1],
  deliveryId: string,
  manualBy: string | null = null,
): Promise<"sent" | "gone"> {
  const prepared = await worker.transaction(async (ctx): Promise<Prepared | null> => {
    const target = await targetOf(ctx, deliveryId);
    if (!target) return null;
    if (!manualBy && (target.status !== "pending" || !target.live)) {
      if (target.status === "pending")
        await ctx.tx.execute(
          sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL WHERE id = ${deliveryId}`,
        );
      return null;
    }
    const refused = await stopped(ctx, target);
    if (refused || target.url === null) {
      await refuseTry(ctx, target, refused ?? "", manualBy);
      return null;
    }
    const secrets = await secretsInForce(
      ctx.tx,
      ctx.ports.kms,
      { organizationId: ctx.session.organizationId, ...target.owner },
      ctx.now,
    );
    const body = JSON.stringify(target.body);
    const at = ctx.clock.now();
    const headers = signedHeaders(secrets, deliveryId, Math.floor(at.getTime() / 1000), body);
    return { target, url: target.url, body, headers, at };
  });
  if (!prepared) return "gone";
  const sent = await post(
    prepared.url,
    prepared.headers,
    prepared.body,
    worker.deps.defaults.webhook_destinations,
  );
  return worker.transaction(async (ctx) => {
    // Read again under the delivery's row lock: another try may have settled meanwhile.
    await ctx.tx.execute(
      sql`SELECT id FROM webhook_deliveries WHERE id = ${deliveryId} FOR UPDATE`,
    );
    const now = await targetOf(ctx, deliveryId);
    const target = { ...prepared.target, attempts: now?.attempts ?? prepared.target.attempts };
    const number = await logAttempt(ctx, target, sent, {
      headers: prepared.headers,
      manualBy,
      at: prepared.at,
    });
    await settle(
      ctx,
      { ...target, status: now?.status ?? target.status },
      sent,
      number,
      manualBy !== null,
    );
    return "sent" as const;
  });
}

/**
 * A try that threw before it could settle, such as a secret that would not open: logged as a try
 * that went nowhere and put back on the schedule, so no delivery is left pending with no try
 * queued (static review B6).
 */
async function triedAndThrew(ctx: OperationContext, deliveryId: string, error: string) {
  const target = await targetOf(ctx, deliveryId).catch(() => undefined);
  if (target?.status !== "pending") return;
  const sent: Sent = {
    status: null,
    headers: {},
    body: null,
    error: `OfRecord could not send it: ${error.slice(0, 300)}`,
    durationMs: 0,
  };
  const number = await logAttempt(ctx, target, sent, { headers: {}, manualBy: null, at: ctx.now });
  await settle(ctx, target, sent, number, false);
}

export const deliver = defineJobKind({
  name: DELIVER_JOB,
  payload: z.object({ delivery_id: z.string(), manual_by: z.string().optional() }),
  // Each try is a job of its own, so the queue's own retry is not the schedule.
  maxAttempts: 1,
  leaseSeconds: 60,
  async perform(job, worker) {
    await attempt(worker, job.payload.delivery_id, job.payload.manual_by ?? null);
  },
  async onFailed(ctx, job, error) {
    if (!job.payload.manual_by) await triedAndThrew(ctx, job.payload.delivery_id, error);
  },
});
