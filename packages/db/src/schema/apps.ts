import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, emptyTextArray, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (contracts/webhooks.ts). */
export const webhookStatuses = ["active", "disabled"] as const;
export const webhookDisabledReasons = [
  "by_owner",
  "failing",
  "receiver_gone",
  "owner_removed",
] as const;
export const deliveryStatuses = ["pending", "delivered", "failed", "cancelled"] as const;
export const callbackEndReasons = [
  "case_ended",
  "cancelled",
  "expired",
  "receiver_ended",
  "uninstalled",
] as const;

/**
 * One App installed in one Organization (ADR 0014, section 1; docs/data-model.md, Apps): the
 * manifest granted, the sensitive Scopes ticked by name, the Projects chosen, who approved it, and
 * its credential: a client id, and a secret stored only as its SHA-256, or a public key it signs its
 * token requests with. A version that asks for more waits in `pending_manifest` and grants nothing
 * until approved. An Installation is found by its client id before any Actor is bound
 * (`app.installation_client_id`), as a session is by its token. Uninstalling keeps the row.
 */
export const installations = pgTable(
  "installations",
  {
    id: id(),
    organizationId: organizationId(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    actorId: uuid("actor_id").notNull(),
    clientId: text("client_id").notNull(),
    secretHash: text("secret_hash").notNull(),
    publicKey: jsonb("public_key"),
    apiVersion: text("api_version").notNull(),
    version: integer("version").notNull().default(1),
    manifest: jsonb("manifest").notNull(),
    sensitive: text("sensitive").array().notNull().default(emptyTextArray),
    projectIds: uuid("project_ids").array().notNull(),
    pendingManifest: jsonb("pending_manifest"),
    pendingAt: timestamptz("pending_at"),
    approvedByActorId: uuid("approved_by_actor_id").notNull(),
    approvedAt: timestamptz("approved_at").notNull(),
    uninstalledAt: timestamptz("uninstalled_at"),
    uninstalledByActorId: uuid("uninstalled_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("installations", t);
    return [
      ...c.scoped(),
      c.sha256(t.secretHash),
      c.actor(t.actorId),
      c.actor(t.approvedByActorId, "approved_by_actor_id"),
      c.actor(t.uninstalledByActorId, "uninstalled_by_actor_id"),
      c.check(
        "uninstalled",
        sql`(${t.uninstalledAt} is null) = (${t.uninstalledByActorId} is null)`,
      ),
      c.check("pending", sql`(${t.pendingManifest} is null) = (${t.pendingAt} is null)`),
      c.check("projects", sql`cardinality(${t.projectIds}) > 0`),
      c.unique(t.clientId),
      c.unique(t.secretHash),
      c.unique(t.actorId),
      uniqueIndex("installations_live_slug_unique")
        .on(t.organizationId, t.slug)
        .where(sql`${t.uninstalledAt} is null`),
    ];
  },
);

/**
 * An Installation's short-lived access tokens (docs/security.md, App credentials), each a random
 * secret stored only as its SHA-256 and found by that hash before any Actor is bound
 * (`app.installation_token_hash`). `operations` narrows one to some of the granted Scopes. A token
 * got with a signed assertion keeps the assertion's `jti`, so the same assertion is refused again.
 */
export const installationTokens = pgTable(
  "installation_tokens",
  {
    id: id(),
    organizationId: organizationId(),
    installationId: uuid("installation_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    operations: text("operations").array(),
    assertionJti: text("assertion_jti"),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    /** When a call last used it, kept at most once a minute (parity P-B2). */
    lastUsedAt: timestamptz("last_used_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("installation_tokens", t);
    return [
      ...c.scoped(),
      c.sha256(t.tokenHash),
      c.ref(t.installationId, (): Scoped => installations, { name: "installation_id" }),
      c.unique(t.tokenHash),
      c.unique(t.installationId, t.assertionJti),
      // The hourly purge reads tokens by expiry (db A-4); the unique key above leads with the
      // Installation, so lookups by it need no index of their own (db C-17).
      c.index(t.expiresAt),
    ];
  },
);

/**
 * A secret OfRecord signs with (Standard Webhooks), encrypted through the KMS port: a webhook's, or
 * an Installation's for the callbacks its `start-case` named. Rotating adds a row and sets the old
 * one's `expires_at`, until which both sign.
 */
export const signingSecrets = pgTable(
  "signing_secrets",
  {
    id: id(),
    organizationId: organizationId(),
    webhookId: uuid("webhook_id"),
    installationId: uuid("installation_id"),
    ciphertext: text("ciphertext").notNull(),
    hint: text("hint").notNull(),
    expiresAt: timestamptz("expires_at"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("signing_secrets", t);
    return [
      ...c.scoped(),
      c.ref(t.webhookId, (): Scoped => webhooks, { name: "webhook_id" }),
      c.ref(t.installationId, (): Scoped => installations, { name: "installation_id" }),
      c.check("owner", sql`num_nonnulls(${t.webhookId}, ${t.installationId}) = 1`),
      c.index(t.webhookId),
      c.index(t.installationId),
      // One secret without an end per owner: a rotation ends the old ones first (service D-15).
      uniqueIndex("signing_secrets_live_webhook_unique")
        .on(t.webhookId)
        .where(sql`${t.expiresAt} is null`),
      uniqueIndex("signing_secrets_live_installation_unique")
        .on(t.installationId)
        .where(sql`${t.expiresAt} is null`),
    ];
  },
);

/**
 * A subscription that delivers the change feed's events its owner reads to a URL (ADR 0014,
 * section 2). `cursor` is the last event sequence it has read; deleting keeps the row, and its log.
 */
export const webhooks = pgTable(
  "webhooks",
  {
    id: id(),
    organizationId: organizationId(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    installationId: uuid("installation_id"),
    url: text("url").notNull(),
    description: text("description"),
    events: text("events").array().notNull().default(emptyTextArray),
    apiVersion: text("api_version").notNull(),
    status: text("status", { enum: webhookStatuses }).notNull().default("active"),
    disabledReason: text("disabled_reason", { enum: webhookDisabledReasons }),
    disabledAt: timestamptz("disabled_at"),
    cursor: bigint("cursor", { mode: "number" }).notNull().default(0),
    deletedAt: timestamptz("deleted_at"),
    deletedByActorId: uuid("deleted_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("webhooks", t);
    return [
      ...c.scoped(),
      c.actor(t.ownerActorId, "owner_actor_id"),
      c.actor(t.deletedByActorId, "deleted_by_actor_id"),
      c.ref(t.installationId, (): Scoped => installations, { name: "installation_id" }),
      c.oneOf(t.status, webhookStatuses),
      c.oneOf(t.disabledReason, webhookDisabledReasons),
      c.check(
        "disabled",
        sql`(${t.status} = 'disabled') = (${t.disabledAt} is not null) and (${t.disabledAt} is null) = (${t.disabledReason} is null)`,
      ),
      c.check("deleted", sql`(${t.deletedAt} is null) = (${t.deletedByActorId} is null)`),
      c.index(t.ownerActorId),
      c.index(t.installationId),
    ];
  },
);

/**
 * A Case's callback, named on `start-case` by an App (ADR 0014, section 3): OfRecord posts its
 * interim states and, once, its end there, signed with the Installation's signing secret, then
 * forgets the URL. It belongs to one Case and one Installation, and expires at `expires_at`, at the
 * Case's end, or when it is cancelled, whichever is first. `cursor` is the last event it has read.
 */
export const caseCallbacks = pgTable(
  "case_callbacks",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    installationId: uuid("installation_id").notNull(),
    /** The address without its query, which may carry a capability signature: what anyone reads. */
    url: text("url").notNull(),
    /**
     * The whole address, sealed through the KMS port, opened only to send; cleared once the wait is
     * over and its last message settled, as ADR 0014 says OfRecord then forgets it (static review B8).
     */
    urlSealed: text("url_sealed"),
    expiresAt: timestamptz("expires_at").notNull(),
    cursor: bigint("cursor", { mode: "number" }).notNull().default(0),
    endedAt: timestamptz("ended_at"),
    endReason: text("end_reason", { enum: callbackEndReasons }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("case_callbacks", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases, { name: "case_id" }),
      c.ref(t.installationId, (): Scoped => installations, { name: "installation_id" }),
      c.oneOf(t.endReason, callbackEndReasons),
      c.check("ended", sql`(${t.endedAt} is null) = (${t.endReason} is null)`),
      c.index(t.caseId),
      c.index(t.installationId),
    ];
  },
);

/**
 * One message to a webhook or a callback: its id is the `webhook-id` every try and every redelivery
 * sends, and its body the thin one sent. Its standing moves; each try is in
 * `webhook_delivery_attempts`, which never changes.
 */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    organizationId: organizationId(),
    webhookId: uuid("webhook_id"),
    caseCallbackId: uuid("case_callback_id"),
    eventId: uuid("event_id"),
    eventType: text("event_type").notNull(),
    body: jsonb("body").notNull(),
    status: text("status", { enum: deliveryStatuses }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamptz("next_attempt_at"),
    deliveredAt: timestamptz("delivered_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("webhook_deliveries", t);
    return [
      ...c.scoped(),
      c.ref(t.webhookId, (): Scoped => webhooks, { name: "webhook_id" }),
      c.ref(t.caseCallbackId, (): Scoped => caseCallbacks, { name: "case_callback_id" }),
      c.oneOf(t.status, deliveryStatuses),
      c.check("target", sql`num_nonnulls(${t.webhookId}, ${t.caseCallbackId}) = 1`),
      c.check("delivered", sql`(${t.status} = 'delivered') = (${t.deliveredAt} is not null)`),
      c.index(t.webhookId, t.id),
      c.index(t.caseCallbackId),
      // A webhook's deliveries still being tried after failing, for `failing_since` (wave 7, SA-7).
      index("webhook_deliveries_failing_idx")
        .on(t.webhookId, t.createdAt)
        .where(sql`${t.status} = 'pending' AND ${t.attempts} > 0`),
      // The log purge reads settled deliveries by when they last changed (db A-4).
      index("webhook_deliveries_settled_idx").on(t.updatedAt).where(sql`${t.status} <> 'pending'`),
    ];
  },
);

/**
 * Each try at a delivery, as its log shows it: what was sent, less any secret, and what the
 * receiver answered, its first 2 KB. Append-only.
 */
export const webhookDeliveryAttempts = pgTable(
  "webhook_delivery_attempts",
  {
    id: id(),
    organizationId: organizationId(),
    deliveryId: uuid("delivery_id").notNull(),
    number: integer("number").notNull(),
    requestedByActorId: uuid("requested_by_actor_id"),
    url: text("url").notNull(),
    requestHeaders: jsonb("request_headers").notNull(),
    statusCode: integer("status_code"),
    responseBody: text("response_body"),
    responseHeaders: jsonb("response_headers").notNull(),
    error: text("error"),
    durationMs: integer("duration_ms").notNull(),
    attemptedAt: timestamptz("attempted_at").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("webhook_delivery_attempts", t);
    return [
      ...c.scoped(),
      c.ref(t.deliveryId, (): Scoped => webhookDeliveries, { name: "delivery_id" }),
      c.actor(t.requestedByActorId, "requested_by_actor_id"),
      c.unique(t.deliveryId, t.number),
      // The log purge reads tries by age (db A-4).
      c.index(t.createdAt),
    ];
  },
);
