import { uuidv7 } from "@ofrecord/db/ids";
import { type DeliveryRow, newestApiVersion, type WebhookRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/webhooks";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, notFound } from "../errors.ts";
import { newestSequenceIn } from "../events.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { deliver } from "./deliveries.ts";
import { destinationRefusal } from "./destination.ts";
import { expireSecrets, newSigningSecret, secretState, storeSecret } from "./signing.ts";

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
  events: string[];
  api_version: string;
  status: "active" | "disabled";
  disabled_reason: "by_owner" | "failing" | null;
  disabled_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
}

const columns = sql`id, owner_actor_id, installation_id, url, description, events, api_version, status, disabled_reason,
  disabled_at, deleted_at, created_at`;

const ownerOf = (organizationId: string, webhookId: string) => ({ organizationId, webhookId });

/** A webhook in its wire shape, with its secret's hint and its newest delivery's standing. */
async function webhookRow(ctx: OperationContext, row: WebhookDbRow): Promise<WebhookRow> {
  const secret = await secretState(ctx.tx, ownerOf(ctx.session.organizationId, row.id), ctx.now);
  const last = await one<{ status: string; at: Date; status_code: number | null }>(
    ctx.tx,
    sql`SELECT d.status, COALESCE(a.attempted_at, d.created_at) AS at, a.status_code
          FROM webhook_deliveries d
          LEFT JOIN LATERAL (SELECT attempted_at, status_code FROM webhook_delivery_attempts
                              WHERE delivery_id = d.id ORDER BY number DESC LIMIT 1) a ON true
         WHERE d.webhook_id = ${row.id} ORDER BY d.id DESC LIMIT 1`,
  );
  return {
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
    secret_hint: secret.hint,
    previous_secret_expires_at: secret.previousExpiresAt?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    last_delivery: last
      ? { status: last.status, at: last.at.toISOString(), status_code: last.status_code }
      : null,
  };
}

const administers = (ctx: OperationContext) => ctx.permissions.organization.has("org.manage");

/** A webhook the caller owns, or any for an administrator; not found otherwise, or once deleted. */
async function ownWebhook(ctx: OperationContext, id: string): Promise<WebhookDbRow> {
  const row = await one<WebhookDbRow>(
    ctx.tx,
    sql`SELECT ${columns} FROM webhooks WHERE id = ${id} AND deleted_at IS NULL`,
  );
  if (!row || (row.owner_actor_id !== ctx.actor.id && !administers(ctx)))
    throw notFound("That webhook was not found.");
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
  webhookRow(
    ctx,
    (await one<WebhookDbRow>(
      ctx.tx,
      sql`SELECT ${columns} FROM webhooks WHERE id = ${id}`,
    )) as WebhookDbRow,
  );

const listWebhooks = implement(contracts.listWebhooks, {
  scope: "handler",
  async handler(ctx) {
    const found = await rows<WebhookDbRow>(
      ctx.tx,
      sql`SELECT ${columns} FROM webhooks WHERE deleted_at IS NULL
           ${administers(ctx) ? sql`` : sql`AND owner_actor_id = ${ctx.actor.id}`}
           ORDER BY created_at DESC, id DESC`,
    );
    return { items: await Promise.all(found.map((r) => webhookRow(ctx, r))) };
  },
});

const getWebhook = implement(contracts.getWebhook, {
  scope: "handler",
  async handler(ctx, input) {
    return webhookRow(ctx, await ownWebhook(ctx, input.webhook_id));
  },
});

const createWebhook = implement(contracts.createWebhook, {
  scope: "handler",
  prepare: (deps, _caller, input) => checkDestination(deps, input.url),
  async handler(ctx, input) {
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
    if (!row || (row.owner_actor_id !== ctx.actor.id && !administers(ctx)))
      throw notFound("That webhook was not found.");
    if (row.deleted_at) return webhookRow(ctx, row);
    await ctx.tx.execute(
      sql`UPDATE webhooks SET deleted_at = ${ctx.now}, deleted_by_actor_id = ${ctx.actor.id} WHERE id = ${row.id}`,
    );
    await ctx.tx.execute(
      sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
           WHERE webhook_id = ${row.id} AND status = 'pending'`,
    );
    await recorded(ctx, "webhook.deleted", row.id, { url: row.url });
    changed(ctx, row.id);
    return reread(ctx, row.id);
  },
});

const rotateWebhookSecret = implement(contracts.rotateWebhookSecret, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await ownWebhook(ctx, input.webhook_id);
    const hours = input.previous_expires_in_hours ?? 24;
    const owner = ownerOf(ctx.session.organizationId, row.id);
    await expireSecrets(ctx.tx, owner, new Date(ctx.now.getTime() + hours * 3_600_000));
    const secret = newSigningSecret();
    await storeSecret(ctx.tx, ctx.ports.kms, owner, secret, {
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
    const [answer] = await deliveryRows(ctx.tx, [delivery]);
    return answer as DeliveryRow;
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
];
