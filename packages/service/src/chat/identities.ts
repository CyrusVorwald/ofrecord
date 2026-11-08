import { randomInt } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { approvalCard } from "@ofrecord/engine";
import type { ChatConversation, ChatUser, KmsPort } from "@ofrecord/ports";
import {
  type ChatIdentityBasis,
  type ChatIdentityRow,
  type ChatPlatform,
  chatPlatforms,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/chat";
import { chatPlatformNames } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { databaseCode, databaseConstraint, invalid, notFound, notPermitted } from "../errors.ts";
import { sameBytes, sha256Base64Url } from "../hash.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { seal, unsealFresh } from "../sealed.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { closeCardsAsSystem, closeCardsOf } from "./queue.ts";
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
 *
 * A link heard in chat proves nothing about who opens it: a stranger could send theirs to an
 * approver (static review C-2). So a token connects only once the platform proved the account to
 * the person who opens it, and it then names that person (`proven_for`): Sign in with Slack
 * returned the same user and workspace, or the code OfRecord posted to the Teams account came back
 * on the page (`code_hash`), as Bot Framework's account linking asks for a magic code.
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
  /** The Actor the platform proved the account to; a token without one does not connect. */
  proven_for: z.string().optional(),
  /** The hash of the code posted to the account, which the person must give back. */
  code_hash: z.string().optional(),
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
    /** The nonce of the link this token carries on, so that link works once too. */
    nonce?: string;
    provenFor?: string;
    codeHash?: string;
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
    nonce: input.nonce ?? uuidv7(),
    expires_at: input.now.getTime() + CONNECT_MINUTES * 60_000,
    ...(input.provenFor ? { proven_for: input.provenFor } : {}),
    ...(input.codeHash ? { code_hash: input.codeHash } : {}),
  };
  return seal(kms, token, PURPOSE);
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
  const opened = await unsealFresh(kms, ConnectToken, sealed, PURPOSE, now);
  if (opened.ok) return { ok: true, token: opened.value };
  return opened.reason === "expired"
    ? { ok: false, reason: "expired", platform: opened.value.platform }
    : { ok: false, reason: "invalid" };
}

/** A six-digit code for the account to give back, and its hash, which alone is sealed. */
export function connectCode(): { code: string; hash: string } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  return { code, hash: codeHash(code) };
}

const codeHash = sha256Base64Url;

const sameCode = (hash: string, code: string | undefined) => {
  if (code === undefined) return false;
  return sameBytes(Buffer.from(hash), Buffer.from(codeHash(code.replace(/\s/g, ""))));
};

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
 * theirs for that account becomes `entra_same_tenant`. Another Member's connection of it gives way:
 * Entra proved the account is this person's, where a connection proved only that someone opened a
 * link (static review C-2), so it is revoked and recorded, and the account becomes theirs. Read and
 * written as the System, since another Member's row is theirs alone to read.
 */
export async function recordEntraIdentity(
  tx: Tx,
  scope: { organizationId: string; actorId: string; now: Date },
  entra: { tenantId: string; objectId: string },
): Promise<void> {
  const user = { tenantId: entra.tenantId, userId: entra.objectId };
  await asSystem(tx, scope, async (sys) => {
    const live = await liveIdentity(sys, "teams", user);
    if (live?.actor_id === scope.actorId) {
      if (live.basis !== "entra_same_tenant")
        await sys.execute(
          sql`UPDATE chat_identities SET basis = 'entra_same_tenant' WHERE id = ${live.id}`,
        );
      return;
    }
    // Only a live row is revoked: a sign-in at the same moment that revoked it first records it.
    const taken = live
      ? await rows<{ id: string }>(
          sys,
          sql`UPDATE chat_identities SET revoked_at = ${scope.now}
               WHERE id = ${live.id} AND revoked_at IS NULL RETURNING id`,
        )
      : [];
    if (live && taken.length > 0) {
      await audit(sys, scope, {
        kind: "chat_identity.revoked",
        actorId: null,
        channel: "system",
        subjectKind: "chat_identity",
        subjectId: live.id,
        detail: { reason: "entra_sign_in", taken_by_actor_id: scope.actorId },
      });
      await closeCardsOf(sys, scope, [live.id], approvalCard.disconnected("teams"));
    }
    // A sign-in at the same moment may have added the account first; that row stands.
    await sys.execute(
      sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, basis, created_at, updated_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${scope.organizationId}, ${scope.actorId}, 'teams', ${user.tenantId}, ${user.userId}, 'entra_same_tenant', ${scope.now}, ${scope.now}, ${scope.actorId})
          ON CONFLICT (organization_id, platform, tenant_id, user_id) WHERE revoked_at IS NULL DO NOTHING`,
    );
  });
}

/** Ends every connection of a removed Member (ADR 0014: removing a Member ends their connections). */
export async function revokeIdentitiesOf(
  tx: Tx,
  scope: { organizationId: string; actorId: string; now: Date },
  actorId: string,
): Promise<number> {
  const revoked = await rows<{ id: string; platform: ChatPlatform }>(
    tx,
    sql`UPDATE chat_identities SET revoked_at = ${scope.now} WHERE actor_id = ${actorId} AND revoked_at IS NULL RETURNING id, platform`,
  );
  await closeCardsAsSystem(tx, scope, revoked);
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
    unproven: `Open the connect link in a browser to confirm this ${name} account is yours.`,
    notYours: `This connect link was confirmed by another member. ${again}`,
    wrongCode: `That code is not the one OfRecord sent to this ${name} account. Check the code and enter it again.`,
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
 * Why a token's proof does not hold for the caller, or null: the platform proved the account to
 * them, and where it posted a code, the code came back.
 */
function proofRefusal(
  token: ConnectToken,
  actorId: string,
  code: string | undefined,
  problems: ReturnType<typeof tokenProblems>,
): string | null {
  if (!token.proven_for) return problems.unproven;
  if (token.proven_for !== actorId) return problems.notYours;
  if (token.code_hash && !sameCode(token.code_hash, code)) return problems.wrongCode;
  return null;
}

/**
 * What a Connect button's token connects, or why it does not: a token OfRecord sealed, in time,
 * proven to the caller, not used, for a platform the deployment draws on, in a workspace the
 * Organization added, and an account no other Member holds, which only the System reads. With
 * the caller's own live row for the account, if any.
 */
async function connectable(ctx: OperationContext, sealed: string, code: string | undefined) {
  const opened = await unsealConnect(ctx.ports.kms, sealed, ctx.now);
  if (!opened.ok)
    throw invalid(
      tokenProblems(opened.reason === "expired" ? opened.platform : undefined)[opened.reason],
    );
  const { token } = opened;
  const problems = tokenProblems(token.platform);
  if (!drawsOn(ctx, token.platform))
    throw notFound(`This deployment does not use ${chatPlatformNames[token.platform]}.`);
  const unproven = proofRefusal(token, ctx.actor.id, code, problems);
  if (unproven) throw invalid(unproven);
  const tenantId = await tenantFor(ctx, token);
  if (!tenantId) throw invalid(problems.noWorkspace);
  const user = { tenantId, userId: token.user_id };
  const { used, live } = await asSystem(ctx.tx, ctx.session, async (sys) => ({
    used: await one(sys, sql`SELECT 1 FROM chat_identities WHERE connect_nonce = ${token.nonce}`),
    live: await liveIdentity(sys, token.platform, user),
  }));
  if (used) throw invalid(problems.used);
  if (live && live.actor_id !== ctx.actor.id) throw invalid(problems.taken);
  return { token, user, live, problems };
}

/**
 * Inserts the connection; a nonce or account another Organization holds meanwhile, which row-level
 * security hid from the checks above, is refused as used or taken rather than failing.
 */
async function insertIdentity(
  ctx: OperationContext,
  found: Awaited<ReturnType<typeof connectable>>,
): Promise<string> {
  const { token, user, live, problems } = found;
  const id = uuidv7();
  try {
    await ctx.tx.transaction((sp) =>
      sp.execute(
        sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, app_user_id, display_name, basis,
              service_url, conversation_id, connect_nonce, created_at, updated_at, created_by_actor_id)
            VALUES (${id}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${token.platform}, ${user.tenantId}, ${user.userId}, ${token.app_user_id ?? null},
              ${token.name ?? null}, ${live?.basis ?? "connected"}, ${token.service_url ?? null}, ${token.conversation_id ?? null}, ${token.nonce},
              ${ctx.now}, ${ctx.now}, ${ctx.actor.id})`,
      ),
    );
  } catch (error) {
    if (databaseCode(error) !== "23505") throw error;
    throw invalid(databaseConstraint(error)?.includes("nonce") ? problems.used : problems.taken);
  }
  return id;
}

const connectChatIdentity = implement(contracts.connectChatIdentity, {
  scope: "own",
  async handler(ctx, input) {
    if (ctx.actor.kind !== "member")
      throw notPermitted("Only a member can connect a chat account.");
    const found = await connectable(ctx, input.token, input.code);
    const { token, user, live } = found;
    // Connecting an account already theirs ends the older row, so the token's nonce is kept once.
    if (live)
      await ctx.tx.execute(
        sql`UPDATE chat_identities SET revoked_at = ${ctx.now} WHERE id = ${live.id} AND revoked_at IS NULL`,
      );
    const id = await insertIdentity(ctx, found);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_identity.connected",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_identity",
      subjectId: id,
      detail: {
        platform: token.platform,
        tenant_id: user.tenantId,
        user_id: user.userId,
        proof: token.code_hash ? "code" : "platform_sign_in",
      },
    });
    const row = await identityById(ctx.tx, id);
    if (!row) throw notFound();
    return asRow(row);
  },
});

const disconnectChatIdentity = implement(contracts.disconnectChatIdentity, {
  scope: "own",
  async handler(ctx, input) {
    const ended = await one<{ id: string; platform: ChatPlatform }>(
      ctx.tx,
      sql`UPDATE chat_identities SET revoked_at = ${ctx.now}
           WHERE id = ${input.chat_identity_id} AND actor_id = ${ctx.actor.id} AND revoked_at IS NULL RETURNING id, platform`,
    );
    if (!ended) throw notFound("That connected account was not found.");
    await closeCardsAsSystem(ctx.tx, scopeOf(ctx), [ended]);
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
