import { z } from "zod";
import { enumSince, since } from "../api-versions.ts";
import { eventTypes } from "../events.ts";
import { rowId } from "../inputs.ts";
import { pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/**
 * Webhooks (ADR 0014, section 2; docs/api-surface.md, Apps, webhooks, and chat): a subscription
 * that delivers the change feed's events its owner can read to a URL, thin, signed to Standard
 * Webhooks under its own secret, retried for three days, each attempt in a delivery log its owner
 * reads and can send again. `create-webhook` and `delete-webhook` are the REST Hook subscribe and
 * unsubscribe calls an automation tool makes.
 */

const webhookUrl = z
  .string({ error: "Enter the address to send to." })
  .trim()
  .min(1, "Enter the address to send to.")
  .max(2000, "An address is at most 2,000 characters.")
  .refine(
    (u) => URL.canParse(u),
    "Enter a full address, such as https://hooks.example.com/ofrecord.",
  );

/** Every event but a Draft's, which is its owner's alone and never leaves OfRecord. */
const webhookEvent = enumSince(
  z
    .enum(eventTypes)
    .exclude(["draft.changed", "meeting.changed", "transcript.changed", "context.changed"]),
  {
    "case.requirement_unattended": "2026-10-21",
    "record.archived": "2026-10-21",
    "comment.resolved": "2026-10-21",
    "comment.unresolved": "2026-10-21",
  },
);
/** The events chosen, at least one; leaving `events` out sends every event (wave 7: an empty list was read as every event). */
const events = z
  .array(webhookEvent, { error: "Choose the events to send." })
  .min(1, "Choose at least one event, or All events.")
  .max(webhookEvent.options.length);

const description = z.string().trim().max(200, "A description is at most 200 characters.");

const webhookStatuses = ["active", "disabled"] as const;
/** Why a webhook stopped: its owner turned it off, or its deliveries failed for three days. */
/**
 * Why a webhook is off: its owner turned it off, its deliveries failed for three days, its receiver
 * answered 410 Gone (Standard Webhooks), or its owner was removed from the Organization. An open
 * response enum (`x-ofrecord-open-enum`), so a reason added within the API version is an addition.
 */
const disabledReasons = ["by_owner", "failing", "receiver_gone", "owner_removed"] as const;
export const WebhookRow = z
  .object({
    id: z.string(),
    url: z.string(),
    description: z.string().nullable(),
    /** The event types it sends; empty sends every type its owner reads. */
    events: z.array(z.string()),
    status: z.enum(webhookStatuses),
    disabled_reason: z.enum(disabledReasons).nullable(),
    disabled_at: z.string().nullable(),
    /** The Member or App Actor it belongs to, whose reading decides what it delivers. */
    owner_actor_id: z.string(),
    /** The Installation whose App Actor owns it, or null for a Member's. */
    installation_id: z.string().nullable(),
    /** The API version its bodies name: its owner's, when it was made (ADR 0015, section 8). */
    api_version: z.string(),
    /** The last characters of its secret, so its owner can tell which one a receiver holds. */
    secret_hint: z.string(),
    /** While a rotated secret still signs beside the new one, when it stops; else null. */
    previous_secret_expires_at: z.string().nullable(),
    created_at: z.string(),
    /** Its newest delivery's standing, or null before its first. */
    last_delivery: z
      .object({ status: z.string(), at: z.string(), status_code: z.int().nullable() })
      .nullable(),
    /**
     * While a delivery is still being tried after failing, when the oldest such was made (wave 7,
     * SA-7): it turns the webhook off once it has failed for about three days. Null otherwise.
     */
    failing_since: since(z.string().nullable(), "2026-10-21"),
  })
  .meta({ id: "Webhook" });
export type WebhookRow = z.infer<typeof WebhookRow>;

/** A webhook with its secret, answered once: when it is made and when its secret is rotated. */
const WebhookWithSecret = WebhookRow.extend({ secret: z.string() }).meta({
  id: "WebhookWithSecret",
});

const deliveryStatuses = ["pending", "delivered", "failed", "cancelled"] as const;

/** One try at sending a delivery, as the log keeps it: never changed once written. */
const DeliveryAttempt = z.object({
  id: z.string(),
  number: z.int(),
  /** Sent again by hand, by whom; null for an automatic try. */
  requested_by_actor_id: z.string().nullable(),
  /** The URL it was sent to. */
  url: z.string(),
  request_headers: z.record(z.string(), z.string()),
  status_code: z.int().nullable(),
  /** The first 2 KB of what the receiver answered. */
  response_body: z.string().nullable(),
  response_headers: z.record(z.string(), z.string()),
  /** Why it failed before an answer: a timeout, a refused address, an unreachable host. */
  error: z.string().nullable(),
  duration_ms: z.int(),
  attempted_at: z.string(),
});

export const DeliveryRow = z
  .object({
    /** The message id every try and every redelivery sends as `webhook-id`, for a receiver to dedupe by. */
    id: z.string(),
    webhook_id: z.string(),
    event_id: z.string().nullable(),
    event_type: z.string(),
    status: z.enum(deliveryStatuses),
    /** The thin body as sent. */
    body: z.record(z.string(), z.unknown()),
    attempts: z.array(DeliveryAttempt),
    next_attempt_at: z.string().nullable(),
    created_at: z.string(),
    delivered_at: z.string().nullable(),
  })
  .meta({ id: "WebhookDelivery" });
export type DeliveryRow = z.infer<typeof DeliveryRow>;

const webhookId = { webhook_id: rowId };

export const listWebhooks = contract({
  name: "list-webhooks",
  group: "apps",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/webhooks",
  input: z.strictObject({}),
  output: z.object({ items: z.array(WebhookRow) }),
  permissions: [],
  description:
    "The caller's own webhooks, newest first; an administrator reads every webhook in the organization.",
});

export const getWebhook = contract({
  name: "get-webhook",
  group: "apps",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/webhooks/{webhook_id}",
  input: z.strictObject(webhookId),
  output: WebhookRow,
  permissions: [],
  description: "One webhook its owner or an administrator reads.",
});

export const createWebhook = contract({
  name: "create-webhook",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["outside"],
  method: "POST",
  path: "/webhooks",
  status: 201,
  input: z.strictObject({
    url: webhookUrl,
    events: events.optional(),
    description: description.optional(),
  }),
  output: WebhookWithSecret,
  permissions: [],
  archived: "allowed",
  confirmation: "Send events to {url}. Each names only what changed, never its content.",
  description:
    "Subscribes a URL to the events its caller reads (the REST Hook subscribe call): every type, or those listed. Each delivery names what changed and never its content, signed with the secret answered here once. Refused for an address this deployment may not send to.",
});

export const updateWebhook = contract({
  name: "update-webhook",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["outside"],
  method: "PATCH",
  path: "/webhooks/{webhook_id}",
  input: z.strictObject({
    ...webhookId,
    url: webhookUrl.optional(),
    events: events.optional(),
    description: description.nullable().optional(),
    /** Turns it off, or on again; on again, what failed is not sent again unless asked. */
    active: z.boolean().optional(),
  }),
  output: WebhookRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Change where and what this webhook sends.",
  description:
    "Changes a webhook's address, events, or description, or turns it off or on again. Turned on again, it sends what happens from then on.",
});

export const deleteWebhook = contract({
  name: "delete-webhook",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  idempotent: true,
  destructive: true,
  method: "DELETE",
  path: "/webhooks/{webhook_id}",
  input: z.strictObject(webhookId),
  output: WebhookRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Delete this webhook. Nothing more is sent to its address.",
  description:
    "Deletes a webhook (the REST Hook unsubscribe call): nothing more is sent, and deliveries waiting to be tried again are cancelled. Deleting again changes nothing.",
});

export const rotateWebhookSecret = contract({
  name: "rotate-webhook-secret",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: "/webhooks/{webhook_id}/rotate-secret",
  input: z.strictObject({
    ...webhookId,
    /** How long the old secret still signs beside the new one: 0 to 24 hours, 24 when absent. */
    previous_expires_in_hours: z
      .int({ error: "Choose 0 to 24 hours." })
      .min(0, "Choose 0 to 24 hours.")
      .max(24, "Choose 0 to 24 hours.")
      .optional(),
  }),
  output: WebhookWithSecret,
  permissions: [],
  archived: "allowed",
  confirmation: "Make a new secret for this webhook. The old one still signs until it expires.",
  description:
    "Makes a new signing secret, answered once. Until the old one expires, each delivery carries a signature under each, so a receiver can change over without missing one.",
});

export const listWebhookDeliveries = contract({
  name: "list-webhook-deliveries",
  group: "apps",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/webhooks/{webhook_id}/deliveries",
  input: z.strictObject({ ...webhookId, ...pageInput }),
  output: z.object({ items: z.array(DeliveryRow), next_cursor: z.string().nullable() }),
  permissions: [],
  description:
    "A webhook's delivery log, newest first: each delivery's body and every try at it, with what was sent and what the receiver answered.",
});

export const redeliverWebhook = contract({
  name: "redeliver-webhook",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["outside"],
  method: "POST",
  path: "/webhooks/{webhook_id}/deliveries/{delivery_id}/redeliver",
  status: 202,
  input: z.strictObject({ ...webhookId, delivery_id: rowId }),
  output: DeliveryRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Send this delivery again, with the same id.",
  description:
    "Sends a delivery again now, with the same message id so a receiver can tell it apart from a new one, and a fresh timestamp and signature. The try joins its log.",
});

export const pingWebhook = contract({
  name: "ping-webhook",
  group: "apps",
  kind: "write",
  tier: 2,
  sensitive: ["outside"],
  method: "POST",
  path: "/webhooks/{webhook_id}/pings",
  status: 202,
  input: z.strictObject({ ...webhookId }),
  output: DeliveryRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Send a test event to this webhook's address.",
  description:
    "Sends a `ping` event, signed like every other and naming only the webhook, so its owner can check the receiver, as GitHub sends one when a webhook is made. One is sent when a webhook is made too. The try joins its log.",
});

const CaseCallbackRow = z
  .object({
    id: z.string(),
    case_id: z.string(),
    installation_id: z.string(),
    url: z.string(),
    expires_at: z.string(),
    ended_at: z.string().nullable(),
    /** Why the wait ended: the case ended, it was cancelled, it expired, the receiver ended it, or the app was uninstalled. */
    end_reason: z
      .enum(["case_ended", "cancelled", "expired", "receiver_ended", "uninstalled"])
      .nullable(),
  })
  .meta({ id: "CaseCallback" });

export const cancelCaseCallback = contract({
  name: "cancel-case-callback",
  group: "apps",
  kind: "write",
  tier: 2,
  // It tells the App's own system, outside the Organization, that its wait ended.
  sensitive: ["outside"],
  idempotent: true,
  method: "POST",
  path: "/case-callbacks/{case_callback_id}/cancel",
  input: z.strictObject({ case_callback_id: rowId }),
  output: CaseCallbackRow,
  permissions: [],
  archived: "allowed",
  confirmation: "Stop telling the waiting system about this case.",
  description:
    "Ends a callback a `start-case` named, from the app that named it or someone who manages the case's project: nothing more is posted to it. Cancelling again changes nothing.",
});

export const webhookContracts = [
  listWebhooks,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  rotateWebhookSecret,
  listWebhookDeliveries,
  redeliverWebhook,
  pingWebhook,
  cancelCaseCallback,
];
