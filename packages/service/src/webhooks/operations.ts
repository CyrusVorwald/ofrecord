import { uuidv7 } from "@ofrecord/db/ids";
import { type DeliveryRow, newestApiVersion, type WebhookRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/webhooks";
import { type SQL, sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, notFound } from "../errors.ts";
import { newestSequenceIn } from "../events.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { createDelivery, deliver } from "./deliveries.ts";
import { destinationRefusal } from "./destination.ts";
import { requireApprovedHost } from "./hosts.ts";
import { newSigningSecret, rotateSecret, storeSecret } from "./signing.ts";

/**
 * Webhooks (ADR 0014, section 2): a Member or an App subscribes a URL to the events it reads, and
 * reads, changes, and deletes its own; an administrator reads and manages every webhook in the
 * Organization. Each is signed with its own secret, rotated with an overlap, and keeps a delivery
 * log its owner reads and sends again from, as GitHub's Recent Deliveries does.
 */

interface WebhookDbRow {
  id: string;
  owner_actor_id: string;
  installation_id: string | null;
  url: string;
  description: string | null;
  events: WebhookRow["events"];
  api_version: string;
  status: "active" | "disabled";
  disabled_reason: "by_owner" | "failing" | "receiver_gone" | "owner_removed" | null;
  disabled_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
}

const columns = sql`id, owner_actor_id, installation_id, url, description, events, api_version, status, disabled_reason,
  disabled_at, deleted_at, created_at`;

const ownerOf = (organizationId: string, webhookId: string) => ({ organizationId, webhookId });

/**
 * Webhooks with what their wire shape adds: the newest secret's hint and, while an older one still
 * signs, when it stops; and the newest delivery's standing. One query for the whole list, so no
 * list runs a query per row, nor two at once on one connection (exploratory X-S4; pg 9 refuses it).
 */
const withState = (now: Date, where: SQL, tail: SQL = sql`ORDER BY w.id DESC`) =>
  sql`SELECT w.id, w.owner_actor_id, w.installation_id, w.url, w.description, w.events, w.api_version, w.status,
             w.disabled_reason, w.disabled_at, w.deleted_at, w.created_at,
             s.hint AS secret_hint, s.previous_expires_at, l.status AS last_status, l.at AS last_at, l.status_code AS last_status_code,
             -- A delivery still being tried after a failed try; three days on, it turns the webhook off.
             CASE WHEN w.status = 'active' THEN (SELECT min(f.created_at) FROM webhook_deliveries f
                WHERE f.webhook_id = w.id AND f.status = 'pending' AND f.attempts > 0) END AS failing_since
        FROM webhooks w
        LEFT JOIN LATERAL (
          SELECT (array_agg(hint ORDER BY id DESC))[1] AS hint,
                 (array_agg(expires_at ORDER BY id DESC) FILTER (WHERE expires_at IS NOT NULL))[1] AS previous_expires_at
            FROM signing_secrets WHERE webhook_id = w.id AND (expires_at IS NULL OR expires_at > ${now})) s ON true
        LEFT JOIN LATERAL (
          SELECT d.status, COALESCE(a.attempted_at, d.created_at) AS at, a.status_code
            FROM webhook_deliveries d
            LEFT JOIN LATERAL (SELECT attempted_at, status_code FROM webhook_delivery_attempts
                                WHERE delivery_id = d.id ORDER BY number DESC LIMIT 1) a ON true
           WHERE d.webhook_id = w.id ORDER BY d.id DESC LIMIT 1) l ON true
       WHERE ${where}
       ${tail}`;

interface StatedRow extends WebhookDbRow {
  secret_hint: string | null;
  previous_expires_at: Date | null;
  last_status: DeliveryRow["status"] | null;
  last_at: Date | null;
  last_status_code: number | null;
  failing_since: Date | null;
}

/** A webhook in its wire shape, from a row `withState` read. */
const webhookRow = (row: StatedRow): WebhookRow => ({
  id: row.id,
  url: row.url,
  description: row.description,
  events: row.events,
  status: row.status,
  disabled_reason: row.disabled_reason,
  disabled_at: row.disabled_at?.toISOString() ?? null,
  owner_actor_id: row.owner_actor_id,
  installation_id: row.installation_id,
  api_version: row.api_version,
  secret_hint: row.secret_hint ?? "",
  previous_secret_expires_at: row.previous_expires_at?.toISOString() ?? null,
  created_at: row.created_at.toISOString(),
  last_delivery:
    row.last_status && row.last_at
      ? {
          status: row.last_status,
          at: row.last_at.toISOString(),
          status_code: row.last_status_code,
        }
      : null,
  failing_since: row.failing_since?.toISOString() ?? null,
});

/** The webhooks `where` names, each in its wire shape, by one query. */
const statedRows = async (ctx: OperationContext, where: SQL) =>
  (await rows<StatedRow>(ctx.tx, withState(ctx.now, where))).map(webhookRow);

const administers = (ctx: OperationContext) => ctx.permissions.organization.has("org.manage");

/** Whether the caller may change the webhook: its owner, or an administrator. */
const mayChange = (ctx: OperationContext, row: WebhookDbRow) =>
  ctx.permissions.owns(row.owner_actor_id) || ctx.permissions.holds("org.manage", null);

/** A webhook the caller owns, or any for an administrator; not found otherwise, or once deleted. */
async function ownWebhook(ctx: OperationContext, id: string): Promise<WebhookDbRow> {
  const row = await one<WebhookDbRow>(
    ctx.tx,
    sql`SELECT ${columns} FROM webhooks WHERE id = ${id} AND deleted_at IS NULL`,
  );
  if (!row || !mayChange(ctx, row)) throw notFound("That webhook was not found.");
  return row;
}

const recorded = (
  ctx: OperationContext,
  kind: Parameters<typeof audit>[2]["kind"],
  id: string,
  detail: Record<string, unknown> = {},
) =>
  audit(ctx.tx, scopeOf(ctx), {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "webhook",
    subjectId: id,
    detail,
  });

const changed = (ctx: OperationContext, id: string) =>
  ctx.emit([{ type: "webhook.changed", subjectId: id, projectId: null, payload: {} }]);

/** Refuses an address this deployment may not send to, before any transaction opens. */
async function checkDestination(deps: ServiceDeps, url: string | undefined): Promise<void> {
  if (url === undefined) return;
  const refused = await destinationRefusal(url, deps.defaults.webhook_destinations);
  if (refused) throw invalid(refused, [{ path: ["url"], message: refused }]);
}

const reread = async (ctx: OperationContext, id: string) =>
  (await statedRows(ctx, sql`w.id = ${id}`))[0] as WebhookRow;

const listWebhooks = implement(contracts.listWebhooks, {
  scope: "handler",
  async handler(ctx, input) {
    const mine = administers(ctx) ? sql`` : sql`AND w.owner_actor_id = ${ctx.actor.id}`;
    // Newest first, by the id the server mints, which is creation order.
    const found = await pagedRowsBy<StatedRow>(
      ctx.tx,
      input,
      { name: contracts.listWebhooks.name, direction: "desc", keys: [idKey(sql`w.id`)] },
      (p) => withState(ctx.now, sql`w.deleted_at IS NULL ${mine} AND ${p.after}`, p.tail),
    );
    return { items: found.items.map(webhookRow), next_cursor: found.next_cursor };
  },
});

const getWebhook = implement(contracts.getWebhook, {
  scope: "handler",
  async handler(ctx, input) {
    return reread(ctx, (await ownWebhook(ctx, input.webhook_id)).id);
  },
});

const createWebhook = implement(contracts.createWebhook, {
  scope: "own",
  prepare: (deps, _caller, input) => checkDestination(deps, input.url),
  async handler(ctx, input) {
    await requireApprovedHost(ctx.tx, ctx.app?.installationId, input.url, ["url"]);
    const id = uuidv7();
    // It hears what happens from now on: its cursor starts at the newest event.
    const cursor = await newestSequenceIn(ctx.tx, ctx.session.organizationId);
    const events = [...new Set(input.events ?? [])].sort();
    await ctx.tx.execute(
      sql`INSERT INTO webhooks (id, organization_id, owner_actor_id, installation_id, url, description, events, api_version,
            cursor, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${ctx.app?.installationId ?? null}, ${input.url},
            ${input.description || null}, ${sql.param(events)}::text[], ${ctx.app?.apiVersion ?? newestApiVersion},
            ${cursor}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
    );
    const secret = newSigningSecret();
    await storeSecret(ctx.tx, ctx.ports.kms, ownerOf(ctx.session.organizationId, id), secret, {
      id: uuidv7(),
      actorId: ctx.actor.id,
      now: ctx.now,
    });
    await recorded(ctx, "webhook.created", id, { url: input.url, events });
    await ping(ctx, id, ctx.app?.apiVersion ?? newestApiVersion);
    changed(ctx, id);
    return { ...(await reread(ctx, id)), secret };
  },
});

/** A webhook's standing once `active` is applied: turned off by its owner, on again, or as it was. */
function standingAfter(
  row: Pick<WebhookDbRow, "status" | "disabled_reason" | "disabled_at">,
  active: boolean | undefined,
  now: Date,
): Pick<WebhookDbRow, "status" | "disabled_reason" | "disabled_at"> {
  if (active === true && row.status === "disabled")
    return { status: "active", disabled_reason: null, disabled_at: null };
  if (active === false && row.status === "active")
    return { status: "disabled", disabled_reason: "by_owner", disabled_at: now };
  return row;
}

const updateWebhook = implement(contracts.updateWebhook, {
  scope: "handler",
  prepare: (deps, _caller, input) => checkDestination(deps, input.url),
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    await requireApprovedHost(ctx.tx, row.installation_id ?? undefined, input.url, ["url"]);
    const next = standingAfter(row, input.active, ctx.now);
    const turningOff = next.status === "disabled" && row.status === "active";
    // Turned on again it hears what happens from then on, not what it missed.
    const cursor =
      next.status === "active" && row.status === "disabled"
        ? await newestSequenceIn(ctx.tx, ctx.session.organizationId)
        : null;
    await ctx.tx.execute(
      sql`UPDATE webhooks SET
            url = ${input.url ?? row.url},
            description = ${input.description === undefined ? row.description : input.description || null},
            events = ${sql.param(input.events ? [...new Set(input.events)].sort() : row.events)}::text[],
            status = ${next.status}, disabled_reason = ${next.disabled_reason}, disabled_at = ${next.disabled_at},
            cursor = ${cursor === null ? sql`cursor` : cursor}
          WHERE id = ${row.id}`,
    );
    if (turningOff)
      await ctx.tx.execute(
        sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
             WHERE webhook_id = ${row.id} AND status = 'pending'`,
      );
    await recorded(ctx, "webhook.changed", row.id, {
      ...(input.url ? { url: input.url } : {}),
      ...(input.events ? { events: input.events } : {}),
      ...(input.active === undefined ? {} : { active: input.active }),
    });
    changed(ctx, row.id);
    return reread(ctx, row.id);
  },
});

const deleteWebhook = implement(contracts.deleteWebhook, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await one<WebhookDbRow>(
      ctx.tx,
      sql`SELECT ${columns} FROM webhooks WHERE id = ${input.webhook_id}`,
    );
    if (!row || !mayChange(ctx, row)) throw notFound("That webhook was not found.");
    const done = { id: row.id, deleted: true as const };
    if (row.deleted_at) return done;
    // Only a live webhook is deleted, so of two deletes at once the second finds it done.
    const deleted = await ctx.tx.execute(
      sql`UPDATE webhooks SET deleted_at = ${ctx.now}, deleted_by_actor_id = ${ctx.actor.id}
           WHERE id = ${row.id} AND deleted_at IS NULL`,
    );
    if (deleted.rowCount === 0) return done;
    await ctx.tx.execute(
      sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
           WHERE webhook_id = ${row.id} AND status = 'pending'`,
    );
    await recorded(ctx, "webhook.deleted", row.id, { url: row.url });
    changed(ctx, row.id);
    return done;
  },
});

const rotateWebhookSecret = implement(contracts.rotateWebhookSecret, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    const hours = input.previous_expires_in_hours ?? 24;
    const owner = ownerOf(ctx.session.organizationId, row.id);
    const until = new Date(ctx.now.getTime() + hours * 3_600_000);
    const secret = await rotateSecret(ctx.tx, ctx.ports.kms, owner, until, {
      id: uuidv7(),
      actorId: ctx.actor.id,
      now: ctx.now,
    });
    await recorded(ctx, "webhook.secret_rotated", row.id, { previous_expires_in_hours: hours });
    changed(ctx, row.id);
    return { ...(await reread(ctx, row.id)), secret };
  },
});

interface DeliveryDbRow {
  id: string;
  webhook_id: string;
  event_id: string | null;
  event_type: string;
  status: DeliveryRow["status"];
  body: Record<string, unknown>;
  next_attempt_at: Date | null;
  created_at: Date;
  delivered_at: Date | null;
}

interface AttemptDbRow {
  id: string;
  delivery_id: string;
  number: number;
  requested_by_actor_id: string | null;
  url: string;
  request_headers: Record<string, string>;
  status_code: number | null;
  response_body: string | null;
  response_headers: Record<string, string>;
  error: string | null;
  duration_ms: number;
  attempted_at: Date;
}

/** Deliveries in their wire shape, each with every try at it, oldest try first. */
async function deliveryRows(tx: Tx, found: readonly DeliveryDbRow[]): Promise<DeliveryRow[]> {
  const attempts = found.length
    ? await rows<AttemptDbRow>(
        tx,
        sql`SELECT id, delivery_id, number, requested_by_actor_id, url, request_headers, status_code, response_body,
                   response_headers, error, duration_ms, attempted_at
              FROM webhook_delivery_attempts WHERE delivery_id = ANY(${uuidArray(found.map((d) => d.id))})
             ORDER BY delivery_id, number`,
      )
    : [];
  return found.map((d) => ({
    id: d.id,
    webhook_id: d.webhook_id,
    event_id: d.event_id,
    event_type: d.event_type,
    status: d.status,
    body: d.body,
    attempts: attempts
      .filter((a) => a.delivery_id === d.id)
      .map(({ delivery_id: _, attempted_at, ...a }) => ({
        ...a,
        attempted_at: attempted_at.toISOString(),
      })),
    next_attempt_at: d.next_attempt_at?.toISOString() ?? null,
    created_at: d.created_at.toISOString(),
    delivered_at: d.delivered_at?.toISOString() ?? null,
  }));
}

/** One delivery in its wire shape, with its tries. */
async function deliveryRow(tx: Tx, found: DeliveryDbRow): Promise<DeliveryRow> {
  const [row] = await deliveryRows(tx, [found]);
  if (!row) throw new Error("A delivery read as itself answered no row.");
  return row;
}

const deliveryColumns = sql`id, webhook_id, event_id, event_type, status, body, next_attempt_at, created_at, delivered_at`;

const listWebhookDeliveries = implement(contracts.listWebhookDeliveries, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    const page = await pagedRowsBy<DeliveryDbRow>(
      ctx.tx,
      input,
      { name: "webhook-deliveries", direction: "desc", keys: [idKey(sql`id`)] },
      (p) =>
        sql`SELECT ${deliveryColumns} FROM webhook_deliveries WHERE webhook_id = ${row.id} AND ${p.after} ${p.tail}`,
    );
    return { items: await deliveryRows(ctx.tx, page.items), next_cursor: page.next_cursor };
  },
});

const redeliverWebhook = implement(contracts.redeliverWebhook, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    const delivery = await one<DeliveryDbRow>(
      ctx.tx,
      sql`SELECT ${deliveryColumns} FROM webhook_deliveries WHERE id = ${input.delivery_id} AND webhook_id = ${row.id}`,
    );
    if (!delivery) throw notFound("That delivery was not found.");
    await deliver.enqueue(ctx.tx, scopeOf(ctx), {
      delivery_id: delivery.id,
      manual_by: ctx.actor.id,
    });
    await recorded(ctx, "webhook.redelivered", row.id, { delivery_id: delivery.id });
    return deliveryRow(ctx.tx, delivery);
  },
});

/**
 * A `ping`, signed as every message is and naming only its webhook, as GitHub sends one when a
 * webhook is made and Stripe sends a test event on request (parity P-B1); its try joins the log.
 */
const ping = (ctx: OperationContext, webhookId: string, apiVersion: string) =>
  createDelivery(
    ctx.tx,
    scopeOf(ctx),
    { webhookId },
    {
      eventId: null,
      body: {
        id: uuidv7(),
        type: "ping",
        api_version: apiVersion,
        created_at: ctx.now.toISOString(),
        data: { webhook_id: webhookId },
      },
    },
  );

const pingWebhook = implement(contracts.pingWebhook, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    const id = await ping(ctx, row.id, row.api_version);
    await recorded(ctx, "webhook.pinged", row.id, { delivery_id: id });
    const delivery = (await one<DeliveryDbRow>(
      ctx.tx,
      sql`SELECT ${deliveryColumns} FROM webhook_deliveries WHERE id = ${id}`,
    )) as DeliveryDbRow;
    return deliveryRow(ctx.tx, delivery);
  },
});

export const webhookOperations = [
  listWebhooks,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  rotateWebhookSecret,
  listWebhookDeliveries,
  redeliverWebhook,
  pingWebhook,
];
