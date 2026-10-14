import { uuidv7 } from "@ofrecord/db/ids";
import { chatPlatformNames } from "@ofrecord/engine";
import type { ChatConversation, ChatUser, KmsPort } from "@ofrecord/ports";
import {
  type ChatIdentityBasis,
  type ChatIdentityRow,
  type ChatPlatform,
  chatPlatforms,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/chat";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { invalid, notFound, notPermitted } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { liveWorkspace } from "./workspaces.ts";

/**
 * Chat identities (ADR 0014, section 4, core 2 and Who is signed in): a person's Teams or Slack
 * account, connected once through OfRecord's sign-in, or for Teams matched by the Entra tenant the
 * Organization signs in with. A matching address is never a connection.
 */

/** How long a Connect button's token works. */
const CONNECT_MINUTES = 10;
const PURPOSE = { purpose: "chat-connect" };

/**
 * What a Connect button carries, sealed through the KMS port so it cannot be read or changed: the
 * platform and account it connects, the conversation the app heard it in where it did (a sign-in
 * with Slack hears none), a nonce that makes it work once, and when it stops working.
 */
const ConnectToken = z.object({
  platform: z.enum(chatPlatforms),
  tenant_id: z.string().min(1),
  user_id: z.string().min(1),
  app_user_id: z.string().optional(),
  /** The workspace a person signed in to Slack from, where it differs from the tenant. */
  team_id: z.string().optional(),
  name: z.string().optional(),
  service_url: z.string().url().optional(),
  conversation_id: z.string().min(1).optional(),
  nonce: z.string().min(1),
  expires_at: z.number(),
});
export type ConnectToken = z.infer<typeof ConnectToken>;

/**
 * Seals a Connect button's token for `user` on `platform`, heard in `conversation` when it was,
 * working once until `CONNECT_MINUTES` from now.
 */
export async function sealConnect(
  kms: KmsPort,
  input: {
    platform: ChatPlatform;
    user: ChatUser & { teamId?: string };
    conversation?: ChatConversation;
    now: Date;
  },
): Promise<string> {
  const { user, conversation } = input;
  const token: ConnectToken = {
    platform: input.platform,
    tenant_id: user.tenantId,
    user_id: user.userId,
    ...(user.appUserId ? { app_user_id: user.appUserId } : {}),
    ...(user.teamId ? { team_id: user.teamId } : {}),
    ...(user.name ? { name: user.name } : {}),
    ...(conversation
      ? { service_url: conversation.serviceUrl, conversation_id: conversation.conversationId }
      : {}),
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
): Promise<
  | { ok: true; token: ConnectToken }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "expired"; platform: ChatPlatform }
> {
  try {
    const plain = await kms.decrypt({
      ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
      context: PURPOSE,
    });
    const token = ConnectToken.parse(JSON.parse(new TextDecoder().decode(plain)));
    return token.expires_at > now.getTime()
      ? { ok: true, token }
      : { ok: false, reason: "expired", platform: token.platform };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/** A live identity row as the core reads it. */
export interface IdentityRow {
  id: string;
  actor_id: string;
  platform: ChatPlatform;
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
const identityColumns = sql`id, actor_id, platform, tenant_id, user_id, app_user_id, display_name, basis, service_url, conversation_id, revoked_at, created_at`;

/** The live identity of a platform account in the session's Organization. */
const liveIdentity = (
  tx: Tx,
  platform: ChatPlatform,
  user: Pick<ChatUser, "tenantId" | "userId">,
) =>
  one<IdentityRow>(
    tx,
    sql`SELECT ${identityColumns} FROM chat_identities
         WHERE platform = ${platform} AND tenant_id = ${user.tenantId} AND user_id = ${user.userId} AND revoked_at IS NULL`,
  );

/** An Actor's live identity on a platform, which a card there goes to: the newest one. */
export const identityOfActor = (tx: Tx, actorId: string, platform: ChatPlatform) =>
  one<IdentityRow>(
    tx,
    sql`SELECT ${identityColumns} FROM chat_identities
         WHERE actor_id = ${actorId} AND platform = ${platform} AND revoked_at IS NULL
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
  platform: r.platform,
  tenant_id: r.tenant_id,
  display_name: r.display_name,
  basis: r.basis,
  created_at: r.created_at.toISOString(),
});

/**
 * At sign-in through an Entra tenant (ADR 0014, Who is signed in): the person's Teams account is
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
  const live = await liveIdentity(tx, "teams", user);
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

/** Ends every connection of a removed Member (ADR 0014: removing a Member ends their connections). */
export async function revokeIdentitiesOf(tx: Tx, actorId: string, now: Date): Promise<number> {
  const revoked = await rows<{ id: string }>(
    tx,
    sql`UPDATE chat_identities SET revoked_at = ${now} WHERE actor_id = ${actorId} AND revoked_at IS NULL RETURNING id`,
  );
  return revoked.length;
}

/** Where the deployment and the caller's Organization reach people in chat. */
async function surfacesOf(ctx: OperationContext) {
  const teams = ctx.ports.chat?.teams;
  return {
    teams: teams?.inbound === true,
    teams_tab: teams !== undefined && !teams.inbound,
    slack:
      ctx.ports.chat?.slack !== undefined &&
      (await liveWorkspace(ctx.tx, { platform: "slack" })) !== undefined,
  };
}

const listChatIdentities = implement(contracts.listChatIdentities, {
  scope: "handler",
  async handler(ctx) {
    const found = await rows<IdentityRow>(
      ctx.tx,
      sql`SELECT ${identityColumns} FROM chat_identities
           WHERE actor_id = ${ctx.actor.id} AND revoked_at IS NULL ORDER BY created_at, id`,
    );
    return { ...(await surfacesOf(ctx)), items: found.map(asRow) };
  },
});

/**
 * Why a Connect button's token does not connect, said for its platform where the token names one
 * (a token that does not open names none).
 */
export const tokenProblems = (platform?: ChatPlatform) => {
  const name = platform ? chatPlatformNames[platform] : "chat";
  const again =
    platform === "slack"
      ? "Connect Slack again."
      : platform
        ? `Choose Connect in ${name} again.`
        : "Connect your account again.";
  return {
    invalid: `This connect link is not valid. ${again}`,
    expired: `This connect link has expired. It works for ${CONNECT_MINUTES} minutes. ${again}`,
    used: `This connect link was already used. ${again}`,
    taken: `This ${name} account is connected to another member. They can disconnect it in their settings.`,
    noWorkspace: `Your organization has not added OfRecord to this ${name} workspace. Ask an admin to add it in settings.`,
  };
};

/**
 * The tenant a token's account is connected under: Teams' own; for Slack, the live workspace the
 * Organization added that the account signed in to, by its tenant or its workspace, whose tenant
 * a press will name (an Enterprise organization's, where the workspace is in one).
 */
async function tenantFor(ctx: OperationContext, token: ConnectToken): Promise<string | undefined> {
  if (token.platform !== "slack") return token.tenant_id;
  const workspace = await liveWorkspace(ctx.tx, {
    platform: "slack",
    tenantIds: [token.tenant_id, ...(token.team_id ? [token.team_id] : [])],
  });
  return workspace?.tenant_id;
}

/** Whether the deployment draws cards on the platform: an inbound adapter, which a press can reach. */
const drawsOn = (ctx: OperationContext, platform: ChatPlatform) =>
  ctx.ports.chat?.[platform]?.inbound === true;

/**
 * What a Connect button's token connects, or why it does not: a token OfRecord sealed, in time,
 * not used, for a platform the deployment draws on, in a workspace the Organization added, and an
 * account no other Member holds. With the caller's own live row for the account, if any.
 */
async function connectable(ctx: OperationContext, sealed: string) {
  const opened = await unsealConnect(ctx.ports.kms, sealed, ctx.now);
  if (!opened.ok)
    throw invalid(
      tokenProblems(opened.reason === "expired" ? opened.platform : undefined)[opened.reason],
    );
  const { token } = opened;
  const problems = tokenProblems(token.platform);
  if (!drawsOn(ctx, token.platform))
    throw notFound(`This deployment does not use ${chatPlatformNames[token.platform]}.`);
  const used = await one(
    ctx.tx,
    sql`SELECT 1 FROM chat_identities WHERE connect_nonce = ${token.nonce}`,
  );
  if (used) throw invalid(problems.used);
  const tenantId = await tenantFor(ctx, token);
  if (!tenantId) throw invalid(problems.noWorkspace);
  const user = { tenantId, userId: token.user_id };
  const live = await liveIdentity(ctx.tx, token.platform, user);
  if (live && live.actor_id !== ctx.actor.id) throw invalid(problems.taken);
  return { token, user, live };
}

const connectChatIdentity = implement(contracts.connectChatIdentity, {
  scope: "handler",
  async handler(ctx, input) {
    if (ctx.actor.kind !== "member")
      throw notPermitted("Only a member can connect a chat account.");
    const { token, user, live } = await connectable(ctx, input.token);
    // Connecting an account already theirs ends the older row, so the token's nonce is kept once.
    if (live)
      await ctx.tx.execute(
        sql`UPDATE chat_identities SET revoked_at = ${ctx.now} WHERE id = ${live.id}`,
      );
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, app_user_id, display_name, basis,
            service_url, conversation_id, connect_nonce, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${token.platform}, ${user.tenantId}, ${user.userId}, ${token.app_user_id ?? null},
            ${token.name ?? null}, ${live?.basis ?? "connected"}, ${token.service_url ?? null}, ${token.conversation_id ?? null}, ${token.nonce},
            ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_identity.connected",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_identity",
      subjectId: id,
      detail: { platform: token.platform, tenant_id: user.tenantId, user_id: user.userId },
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
