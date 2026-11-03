import { sql } from "drizzle-orm";
import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (contracts/oauth.ts). */
export const oauthClientKinds = ["metadata_document", "registered"] as const;
export const oauthClientAccess = ["read", "write"] as const;
export const oauthScopes = ["read", "read write"] as const;

/**
 * The Organization's list of OAuth clients (ADR 0013, section 9, Clients; docs/data-model.md,
 * OAuth): an MCP or REST OAuth client signs a Member in only while a live row names its client id.
 * Revoking keeps the row; allowing the client again adds a new one. `slug` names the channel its
 * calls are recorded on, `mcp:<slug>`, and is the Organization's alone, revoked rows included, so a
 * channel in the record always names one client.
 */
export const oauthClients = pgTable(
  "oauth_clients",
  {
    id: id(),
    organizationId: organizationId(),
    clientId: text("client_id").notNull(),
    kind: text("kind", { enum: oauthClientKinds }).notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    redirectUris: text("redirect_uris").array().notNull(),
    access: text("access", { enum: oauthClientAccess }).notNull(),
    apiVersion: text("api_version").notNull(),
    revokedAt: timestamptz("revoked_at"),
    revokedByActorId: uuid("revoked_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("oauth_clients", t);
    return [
      ...c.scoped(),
      c.actor(t.revokedByActorId, "revoked_by_actor_id"),
      c.oneOf(t.kind, oauthClientKinds),
      c.oneOf(t.access, oauthClientAccess),
      c.check("revoked", sql`(${t.revokedAt} is null) = (${t.revokedByActorId} is null)`),
      // A client allowed again keeps its slug, so a rule written for its channel still binds it
      // (wave 5 exploratory X-M2): the slug is unique among live clients, and the service never
      // gives one client's slug, live or revoked, to another.
      uniqueIndex("oauth_clients_live_slug_unique")
        .on(t.organizationId, t.slug)
        .where(sql`${t.revokedAt} is null`),
      uniqueIndex("oauth_clients_live_unique")
        .on(t.organizationId, t.clientId)
        .where(sql`${t.revokedAt} is null`),
    ];
  },
);

/**
 * One Member's connection of one allowed client: the authorization code it began with, then its
 * access and refresh tokens, each a random secret stored only as its SHA-256 and found by that
 * hash before any Actor is bound (`app.oauth_secret_hash`), as a session is. The code is spent
 * and each refresh rotates both tokens by a conditional update, so of two racing uses one wins and
 * the other ends the connection; every refresh token it replaced is kept in
 * `oauth_retired_tokens`, so any one of them coming back, which only a thief or a lost
 * answer could send, ends it too (RFC 9700, section 4.14.2). The resource is the MCP endpoint the
 * tokens are for (RFC 8707); a token never works anywhere else.
 */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: id(),
    organizationId: organizationId(),
    oauthClientId: uuid("oauth_client_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    scope: text("scope", { enum: oauthScopes }).notNull(),
    resource: text("resource").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    codeHash: text("code_hash").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    codeExpiresAt: timestamptz("code_expires_at").notNull(),
    codeUsedAt: timestamptz("code_used_at"),
    accessHash: text("access_hash"),
    accessExpiresAt: timestamptz("access_expires_at"),
    refreshHash: text("refresh_hash"),
    refreshExpiresAt: timestamptz("refresh_expires_at"),
    /**
     * The grace of the last rotation (runtime R1-7): the hash of the refresh token it replaced, the
     * pair it answered, sealed through the KMS port to this connection and that hash, and until when
     * the same client presenting the replaced token again gets that pair rather than ending the
     * connection, as a lost answer or two refreshes at once would. One slot, overwritten by the next
     * rotation, so no third pair is ever given; cleared once its 30 seconds pass, and by a CHECK
     * whenever the connection ends (review S2).
     */
    graceHash: text("grace_hash"),
    graceAnswer: text("grace_answer"),
    graceUntil: timestamptz("grace_until"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("oauth_grants", t);
    return [
      ...c.scoped(),
      c.sha256(t.codeHash),
      c.sha256(t.accessHash),
      c.sha256(t.refreshHash),
      c.sha256(t.graceHash),
      c.ref(t.oauthClientId, () => oauthClients, { name: "oauth_client_id" }),
      c.actor(t.actorId),
      c.oneOf(t.scope, oauthScopes),
      c.check(
        "tokens",
        sql`(${t.accessHash} is null) = (${t.codeUsedAt} is null) and (${t.accessHash} is null) = (${t.refreshHash} is null)`,
      ),
      c.check(
        "grace",
        sql`(${t.graceHash} is null) = (${t.graceAnswer} is null) and (${t.graceHash} is null) = (${t.graceUntil} is null) and (${t.revokedAt} is null or ${t.graceHash} is null)`,
      ),
      c.unique(t.codeHash),
      c.unique(t.accessHash),
      c.unique(t.refreshHash),
      c.index(t.oauthClientId),
      c.index(t.actorId),
    ];
  },
);

/**
 * The refresh tokens a connection replaced, its token family (RFC 9700, section 4.14.2): each kept
 * as its hash, found by that hash before any Actor is bound, as the connection is, so presenting
 * any of them again ends the connection. Append-only; written by the rotation that retired it.
 * `created_by_actor_id` is the connection's Member, the session the ending is written under.
 */
export const oauthRetiredTokens = pgTable(
  "oauth_retired_tokens",
  {
    id: id(),
    organizationId: organizationId(),
    oauthGrantId: uuid("oauth_grant_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("oauth_retired_tokens", t);
    return [
      ...c.scoped(),
      c.sha256(t.tokenHash),
      c.ref(t.oauthGrantId, () => oauthGrants, { name: "oauth_grant_id" }),
      c.unique(t.tokenHash),
      c.index(t.oauthGrantId),
    ];
  },
);
