import { uuidv7 } from "@ofrecord/db/ids";
import type { ChatConversation, ChatUser, KmsPort } from "@ofrecord/ports";
import type { ChatIdentityBasis, ChatIdentityRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/chat";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { invalid, notFound, notPermitted } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";

/**
 * Chat identities (ADR 0018, section 5, core 2 and Who is signed in): a person's Teams account,
 * connected once through OfRecord's sign-in, or matched by the Entra tenant the Organization signs
 * in with. A matching address is never a connection.
 */

/** How long a Connect button's token works. */
const CONNECT_MINUTES = 10;
const PURPOSE = { purpose: "chat-connect" };

/**
 * What a Connect button carries, sealed through the KMS port so it cannot be read or changed: the
 * account it connects, the conversation the app heard it in, a nonce that makes it work once, and
 * when it stops working.
 */
const ConnectToken = z.object({
  platform: z.literal("teams"),
  tenant_id: z.string().min(1),
  user_id: z.string().min(1),
  app_user_id: z.string().optional(),
  name: z.string().optional(),
  service_url: z.string().url(),
  conversation_id: z.string().min(1),
  nonce: z.string().min(1),
  expires_at: z.number(),
});
export type ConnectToken = z.infer<typeof ConnectToken>;

/** Seals a Connect button's token for `user`, heard in `conversation`, working once until `CONNECT_MINUTES` from now. */
export async function sealConnect(
  kms: KmsPort,
  input: { user: ChatUser; conversation: ChatConversation; now: Date },
): Promise<string> {
  const { user, conversation } = input;
  const token: ConnectToken = {
    platform: "teams",
    tenant_id: user.tenantId,
    user_id: user.userId,
    ...(user.appUserId ? { app_user_id: user.appUserId } : {}),
    ...(user.name ? { name: user.name } : {}),
    service_url: conversation.serviceUrl,
    conversation_id: conversation.conversationId,
    nonce: uuidv7(),
    expires_at: input.now.getTime() + CONNECT_MINUTES * 60_000,
  };
  const sealed = await kms.encrypt({
    plaintext: new TextEncoder().encode(JSON.stringify(token)),
    context: PURPOSE,
  });
  return Buffer.from(sealed).toString("base64url");
}

/** The token a Connect button carried, or why it does not work: not one OfRecord sealed, or expired. */
export async function unsealConnect(
  kms: KmsPort,
  sealed: string,
  now: Date,
): Promise<{ ok: true; token: ConnectToken } | { ok: false; reason: "invalid" | "expired" }> {
  try {
    const plain = await kms.decrypt({
      ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
      context: PURPOSE,
    });
    const token = ConnectToken.parse(JSON.parse(new TextDecoder().decode(plain)));
    return token.expires_at > now.getTime()
      ? { ok: true, token }
      : { ok: false, reason: "expired" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/** A live identity row as the core reads it. */
export interface IdentityRow {
  id: string;
  actor_id: string;
  tenant_id: string;
  user_id: string;
  app_user_id: string | null;
  display_name: string | null;
  basis: ChatIdentityBasis;
  service_url: string | null;
  conversation_id: string | null;
  revoked_at: Date | null;
  created_at: Date;
}
const identityColumns = sql`id, actor_id, tenant_id, user_id, app_user_id, display_name, basis, service_url, conversation_id, revoked_at, created_at`;

/** The live identity of a platform account in the session's Organization. */
const liveIdentity = (tx: Tx, user: Pick<ChatUser, "tenantId" | "userId">) =>
  one<IdentityRow>(
    tx,
    sql`SELECT ${identityColumns} FROM chat_identities
         WHERE platform = 'teams' AND tenant_id = ${user.tenantId} AND user_id = ${user.userId} AND revoked_at IS NULL`,
  );

/** An Actor's live identity a card goes to: the newest one. */
export const identityOfActor = (tx: Tx, actorId: string) =>
  one<IdentityRow>(
    tx,
    sql`SELECT ${identityColumns} FROM chat_identities
         WHERE actor_id = ${actorId} AND platform = 'teams' AND revoked_at IS NULL
         ORDER BY created_at DESC, id DESC LIMIT 1`,
  );

export const identityById = (tx: Tx, id: string) =>
  one<IdentityRow>(tx, sql`SELECT ${identityColumns} FROM chat_identities WHERE id = ${id}`);

/**
 * Keeps where the app last heard from the account, and the names the platform gave it, so the next
 * card goes to that conversation without opening another.
 */
export async function noteHeard(
  tx: Tx,
  identity: IdentityRow,
  heard: { user: ChatUser; conversation: ChatConversation },
): Promise<void> {
  const { user, conversation } = heard;
  if (
    identity.service_url === conversation.serviceUrl &&
    identity.conversation_id === conversation.conversationId &&
    (user.appUserId ?? identity.app_user_id) === identity.app_user_id &&
    (user.name ?? identity.display_name) === identity.display_name
  )
    return;
  await tx.execute(
    sql`UPDATE chat_identities SET service_url = ${conversation.serviceUrl}, conversation_id = ${conversation.conversationId},
          app_user_id = COALESCE(${user.appUserId ?? null}, app_user_id), display_name = COALESCE(${user.name ?? null}, display_name)
         WHERE id = ${identity.id}`,
  );
}

const asRow = (r: IdentityRow): ChatIdentityRow => ({
  id: r.id,
  platform: "teams",
  tenant_id: r.tenant_id,
  display_name: r.display_name,
  basis: r.basis,
  created_at: r.created_at.toISOString(),
});

/**
 * At sign-in through an Entra tenant (ADR 0018, Who is signed in): the person's Teams account is
 * the same tenant and object, so it counts as signed in with no connecting. A connected row of
 * theirs for that account becomes `entra_same_tenant`; another Member's connection of it is left as
 * it is, and nothing is added, since one account acts for one person.
 */
export async function recordEntraIdentity(
  tx: Tx,
  scope: { organizationId: string; actorId: string; now: Date },
  entra: { tenantId: string; objectId: string },
): Promise<void> {
  const user = { tenantId: entra.tenantId, userId: entra.objectId };
  const live = await liveIdentity(tx, user);
  if (live) {
    if (live.actor_id === scope.actorId && live.basis !== "entra_same_tenant")
      await tx.execute(
        sql`UPDATE chat_identities SET basis = 'entra_same_tenant' WHERE id = ${live.id}`,
      );
    return;
  }
  await tx.execute(
    sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, basis, created_at, updated_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${scope.organizationId}, ${scope.actorId}, 'teams', ${user.tenantId}, ${user.userId}, 'entra_same_tenant', ${scope.now}, ${scope.now}, ${scope.actorId})`,
  );
}

/** Ends every connection of a removed Member (ADR 0018: removing a Member ends their connections). */
export async function revokeIdentitiesOf(tx: Tx, actorId: string, now: Date): Promise<number> {
  const revoked = await rows<{ id: string }>(
    tx,
    sql`UPDATE chat_identities SET revoked_at = ${now} WHERE actor_id = ${actorId} AND revoked_at IS NULL RETURNING id`,
  );
  return revoked.length;
}

/** Whether the deployment draws cards in Teams. */
const hasTeams = (ctx: OperationContext) => ctx.ports.chat?.platform === "teams";

const listChatIdentities = implement(contracts.listChatIdentities, {
  scope: "handler",
  async handler(ctx) {
    const found = await rows<IdentityRow>(
      ctx.tx,
      sql`SELECT ${identityColumns} FROM chat_identities
           WHERE actor_id = ${ctx.actor.id} AND revoked_at IS NULL ORDER BY created_at, id`,
    );
    return { teams: hasTeams(ctx), items: found.map(asRow) };
  },
});

/** Why a Connect button's token does not connect. */
const tokenProblems = {
  invalid: "This connect link is not valid. Choose Connect in Teams again.",
  expired: `This connect link has expired. It works for ${CONNECT_MINUTES} minutes. Choose Connect in Teams again.`,
  used: "This connect link was already used. Choose Connect in Teams again.",
  taken:
    "This Teams account is connected to another member. They can disconnect it in their settings.",
};

const connectChatIdentity = implement(contracts.connectChatIdentity, {
  scope: "handler",
  async handler(ctx, input) {
    if (ctx.actor.kind !== "member")
      throw notPermitted("Only a member can connect a Teams account.");
    if (!hasTeams(ctx)) throw notFound("This deployment does not use Teams.");
    const opened = await unsealConnect(ctx.ports.kms, input.token, ctx.now);
    if (!opened.ok) throw invalid(tokenProblems[opened.reason]);
    const { token } = opened;
    const used = await one(
      ctx.tx,
      sql`SELECT 1 FROM chat_identities WHERE connect_nonce = ${token.nonce}`,
    );
    if (used) throw invalid(tokenProblems.used);
    const user = { tenantId: token.tenant_id, userId: token.user_id };
    const live = await liveIdentity(ctx.tx, user);
    if (live && live.actor_id !== ctx.actor.id) throw invalid(tokenProblems.taken);
    // Connecting an account already theirs ends the older row, so the token's nonce is kept once.
    if (live)
      await ctx.tx.execute(
        sql`UPDATE chat_identities SET revoked_at = ${ctx.now} WHERE id = ${live.id}`,
      );
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, app_user_id, display_name, basis,
            service_url, conversation_id, connect_nonce, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${ctx.actor.id}, 'teams', ${user.tenantId}, ${user.userId}, ${token.app_user_id ?? null},
            ${token.name ?? null}, ${live?.basis ?? "connected"}, ${token.service_url}, ${token.conversation_id}, ${token.nonce},
            ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_identity.connected",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_identity",
      subjectId: id,
      detail: { platform: "teams", tenant_id: user.tenantId, user_id: user.userId },
    });
    const row = await identityById(ctx.tx, id);
    if (!row) throw notFound();
    return asRow(row);
  },
});

const disconnectChatIdentity = implement(contracts.disconnectChatIdentity, {
  scope: "handler",
  async handler(ctx, input) {
    const ended = await one<{ id: string }>(
      ctx.tx,
      sql`UPDATE chat_identities SET revoked_at = ${ctx.now}
           WHERE id = ${input.chat_identity_id} AND actor_id = ${ctx.actor.id} AND revoked_at IS NULL RETURNING id`,
    );
    if (!ended) throw notFound("That connected account was not found.");
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_identity.revoked",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_identity",
      subjectId: ended.id,
      detail: { reason: "disconnected" },
    });
    return { id: ended.id, disconnected: true as const };
  },
});

export const chatIdentityOperations = [
  listChatIdentities,
  connectChatIdentity,
  disconnectChatIdentity,
];
