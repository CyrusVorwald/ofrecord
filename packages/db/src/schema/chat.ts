import { sql } from "drizzle-orm";
import { bigint, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { assignments } from "./case-state.ts";
import { cases } from "./cases.ts";
import { createdAt, emptyUuidArray, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** Approval cards in chat (ADR 0014; docs/data-model.md, Chat). The lists equal `@ofrecord/schemas`'. */
export const chatPlatforms = ["teams", "slack"] as const;
export const chatIdentityBases = ["connected", "entra_same_tenant"] as const;
/**
 * Where one copy of a card stands: `open` with its buttons, `recording` from a press until the
 * decision job settles, `decided` once the Assignment closed on a Decision, `refused` with the
 * engine's sentence, `failed` once the job ran out of attempts, `closed` when the Assignment closed
 * without a Decision or the Case ended.
 */
export const chatCardStates = [
  "open",
  "recording",
  "decided",
  "refused",
  "failed",
  "closed",
] as const;

/**
 * A person's account on a chat platform, connected to their Actor: once through OfRecord's sign-in
 * (`connected`, by a one-time token whose nonce is kept so it works once), or written at sign-in
 * when the Organization signs in with the same Entra tenant (`entra_same_tenant`). One live row per
 * account in an Organization; revoking keeps the row. The conversation is where the app last heard
 * from the person, so a card goes there without opening another.
 */
export const chatIdentities = pgTable(
  "chat_identities",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    platform: text("platform", { enum: chatPlatforms }).notNull(),
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    appUserId: text("app_user_id"),
    displayName: text("display_name"),
    basis: text("basis", { enum: chatIdentityBases }).notNull(),
    serviceUrl: text("service_url"),
    conversationId: text("conversation_id"),
    connectNonce: text("connect_nonce"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("chat_identities", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.oneOf(t.platform, chatPlatforms),
      c.oneOf(t.basis, chatIdentityBases),
      c.check("conversation", sql`(${t.serviceUrl} is null) = (${t.conversationId} is null)`),
      c.unique(t.connectNonce),
      // Named by hand: the generated name passes Postgres's 63 characters.
      uniqueIndex("chat_identities_account_unique")
        .on(t.organizationId, t.platform, t.tenantId, t.userId)
        .where(sql`${t.revokedAt} is null`),
      c.index(t.actorId),
    ];
  },
);

/**
 * A chat workspace the Organization added the app to (ADR 0014; docs/data-model.md, Chat): Slack's
 * "Add to Slack", by OAuth, which grants a bot token for the workspace, or for an Enterprise
 * organization's org-wide install. `tenant_id` is the Enterprise organization's id where there is
 * one, else the workspace's, as a chat identity's. The token is sealed through the KMS port and
 * read only to call the platform; removing the workspace ends it at the platform and clears it,
 * and a token the platform ended is recorded as removed with no Actor. One live row per tenant
 * across every Organization, since the platform gives one bot token per app and workspace and
 * removing it in one would end it for another (static review C-1); the index holds whatever
 * row-level security hides. `state_nonce` is the nonce of the Add to Slack state that last added
 * it, so a state works once. Removing keeps the row.
 */
export const chatWorkspaces = pgTable(
  "chat_workspaces",
  {
    id: id(),
    organizationId: organizationId(),
    platform: text("platform", { enum: chatPlatforms }).notNull(),
    tenantId: text("tenant_id").notNull(),
    teamId: text("team_id"),
    enterpriseId: text("enterprise_id"),
    name: text("name").notNull(),
    scopes: text("scopes").array().notNull(),
    tokenSealed: text("token_sealed"),
    stateNonce: text("state_nonce"),
    revokedAt: timestamptz("revoked_at"),
    revokedByActorId: uuid("revoked_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("chat_workspaces", t);
    return [
      ...c.scoped(),
      c.actor(t.revokedByActorId, "revoked_by_actor_id"),
      c.oneOf(t.platform, chatPlatforms),
      // A live workspace holds its token; one removed by a person was removed when they said.
      c.check("token", sql`${t.revokedAt} is not null or ${t.tokenSealed} is not null`),
      c.check("revoked_by", sql`${t.revokedByActorId} is null or ${t.revokedAt} is not null`),
      uniqueIndex("chat_workspaces_live_unique")
        .on(t.platform, t.tenantId)
        .where(sql`${t.revokedAt} is null`),
      c.unique(t.stateNonce),
    ];
  },
);

/**
 * One copy of an approval card: one per Assignment and person asked, since a pool asks each person
 * in their own conversation. `shown_version` and `evidence_ids` are what the copy showed when it was
 * posted, kept for diagnosis: a press decides on what its own button carries; `revision` counts its changes and `rendered_revision` the last one the platform
 * holds, so the rewrite job sends each change once.
 */
export const chatCards = pgTable(
  "chat_cards",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    assignmentId: uuid("assignment_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    chatIdentityId: uuid("chat_identity_id").notNull(),
    platform: text("platform", { enum: chatPlatforms }).notNull(),
    state: text("state", { enum: chatCardStates }).notNull(),
    /** The engine's refusal, or the line an open copy says above its buttons. */
    line: text("line"),
    shownVersion: bigint("shown_version", { mode: "number" }).notNull(),
    evidenceIds: uuid("evidence_ids").array().notNull().default(emptyUuidArray),
    serviceUrl: text("service_url"),
    conversationId: text("conversation_id"),
    messageId: text("message_id"),
    revision: integer("revision").notNull().default(1),
    renderedRevision: integer("rendered_revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("chat_cards", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.assignmentId, (): Scoped => assignments),
      c.ref(t.chatIdentityId, (): Scoped => chatIdentities),
      c.actor(t.actorId),
      c.oneOf(t.platform, chatPlatforms),
      c.oneOf(t.state, chatCardStates),
      c.check("message", sql`${t.messageId} is null or ${t.conversationId} is not null`),
      c.unique(t.assignmentId, t.actorId, t.platform),
      c.index(t.caseId, t.state),
      c.index(t.chatIdentityId),
    ];
  },
);

/**
 * Each press of a decision button, once: the platform's interaction id is unique, so a retried
 * press finds its row and records nothing twice. Append-only.
 */
export const chatInteractions = pgTable(
  "chat_interactions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    chatCardId: uuid("chat_card_id").notNull(),
    platform: text("platform", { enum: chatPlatforms }).notNull(),
    interactionId: text("interaction_id").notNull(),
    actorId: uuid("actor_id").notNull(),
    outcome: text("outcome").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("chat_interactions", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.chatCardId, (): Scoped => chatCards),
      c.actor(t.actorId),
      c.oneOf(t.platform, chatPlatforms),
      unique("chat_interactions_interaction_unique").on(
        t.organizationId,
        t.platform,
        t.interactionId,
      ),
      c.index(t.chatCardId),
    ];
  },
);
