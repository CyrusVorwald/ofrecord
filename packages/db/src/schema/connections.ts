import { calendarProviders } from "@ofrecord/schemas/context";
import { sql } from "drizzle-orm";
import { pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId } from "./tenancy.ts";

/** What a person's grant reads: their calendar (ADR 0018, section 9) or their apps for context, their mail, chat, and files (ADR 0014, section 7). */
export const accountPurposes = ["calendar", "context"] as const;

/**
 * A person's own read-only grant at a provider, by their choice: the provider, what it is for, the
 * account it is, the refresh token sealed through the KMS port, and the scopes granted. Read by its
 * owner alone. `state_nonce` is the nonce of the connect that made it, so a callback works once.
 * One live row per person, provider, and purpose; disconnecting clears the token and keeps the row.
 */
export const accountConnections = pgTable(
  "account_connections",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    provider: text("provider", { enum: calendarProviders }).notNull(),
    purpose: text("purpose", { enum: accountPurposes }).notNull(),
    account: text("account").notNull(),
    tokenSealed: text("token_sealed"),
    scopes: text("scopes").array().notNull(),
    stateNonce: text("state_nonce").notNull(),
    /**
     * The account's own id at the provider, which never changes where the provider signs one
     * (Entra's object id): what a Teams link's members are checked against (static review SB-2).
     */
    subject: text("subject"),
    /** The provider's tenant the account belongs to (Entra's `tid`), the Organization's own (SB-6). */
    tenantId: text("tenant_id"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("account_connections", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.oneOf(t.provider, calendarProviders),
      c.oneOf(t.purpose, accountPurposes),
      c.check("owner", sql`${t.actorId} = ${t.createdByActorId}`),
      c.check("token", sql`(${t.revokedAt} is null) = (${t.tokenSealed} is not null)`),
      c.check("account_length", sql`length(${t.account}) between 1 and 320`),
      c.unique(t.stateNonce),
      uniqueIndex("account_connections_live_unique")
        .on(t.organizationId, t.actorId, t.provider, t.purpose)
        .where(sql`${t.revokedAt} is null`),
    ];
  },
);
