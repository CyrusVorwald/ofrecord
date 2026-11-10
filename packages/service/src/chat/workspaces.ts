import { uuidv7 } from "@ofrecord/db/ids";
import { jobFailure } from "@ofrecord/engine";
import type { ChatAccess, ChatWorkspaceGrant, KmsPort } from "@ofrecord/ports";
import { type ChatPlatform, chatPlatforms } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/chat";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { databaseCode, databaseConstraint, invalid, notFound, ServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { actorNames } from "../members.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { seal, unseal, unsealFresh } from "../sealed.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { closeCardsAsSystem } from "./queue.ts";

/**
 * The chat workspaces an Organization added OfRecord to (ADR 0014; docs/api-surface.md, Approval
 * cards): Slack's "Add to Slack" by OAuth, whose bot token is sealed through the KMS port, opened
 * only to call Slack, and never read out. An administrator adds one from settings: OfRecord seals a
 * state naming them, Slack sends the browser back with a code, and `add-chat-workspace` checks the
 * state and exchanges the code. Removing one ends its token at Slack and disconnects its members;
 * a token Slack ended itself is found the next time a card is sent with it.
 */

/** How long a sign-in's state works: the time to choose a workspace or an account at Slack. */
const STATE_MINUTES = 10;
/**
 * What a workspace's bot token is sealed bound to: its purpose, the workspace's natural key, its
 * platform and tenant (`chat_workspaces_live_unique`, one live row per pair), and its Organization,
 * so a sealed token copied to another workspace's row, or to a row another Organization holds for
 * the same tenant once this one is removed, does not open (static review N-seal). Not the row's
 * id, which a return racing another for the same workspace may change.
 */
const tokenContext = (w: Pick<WorkspaceRow, "organization_id" | "platform" | "tenant_id">) => ({
  purpose: "chat-workspace-token",
  organization_id: w.organization_id,
  platform: w.platform,
  tenant_id: w.tenant_id,
});
const STATE_PURPOSE = { purpose: "chat-oauth-state" };

/**
 * What OfRecord sends with a browser to the platform's sign-in, sealed so it cannot be read or
 * changed: what for, who started it in which Organization, the nonce a sign-in's ID token must
 * carry back, and when it stops working.
 */
const OAuthState = z.object({
  kind: z.enum(["install", "sign-in"]),
  platform: z.enum(chatPlatforms),
  organization_id: z.string(),
  actor_id: z.string(),
  nonce: z.string(),
  expires_at: z.number(),
  /**
   * For a sign-in that confirms a Connect link: the account the link named, which Slack must sign
   * in, and the link's nonce, so the link works once.
   */
  expect: z
    .object({
      tenant_id: z.string(),
      user_id: z.string(),
      name: z.string().optional(),
      nonce: z.string(),
    })
    .optional(),
});
export type OAuthState = z.infer<typeof OAuthState>;

export async function sealState(
  kms: KmsPort,
  input: Omit<OAuthState, "nonce" | "expires_at"> & { now: Date },
): Promise<{ state: string; nonce: string }> {
  const { now, ...named } = input;
  const nonce = uuidv7();
  const state: OAuthState = {
    ...named,
    nonce,
    expires_at: now.getTime() + STATE_MINUTES * 60_000,
  };
  return { state: await seal(kms, state, STATE_PURPOSE), nonce };
}

/** A state OfRecord sealed, still working, or undefined. */
export async function unsealState(
  kms: KmsPort,
  sealed: string,
  now: Date,
): Promise<OAuthState | undefined> {
  const opened = await unsealFresh(kms, OAuthState, sealed, STATE_PURPOSE, now);
  return opened.ok ? opened.value : undefined;
}

/** Where the platform sends the browser back, on the API process. */
export const oauthReturn = (publicUrl: string, kind: OAuthState["kind"]) =>
  new URL(
    kind === "install" ? "/chat/slack/installed" : "/chat/slack/connected",
    new URL(publicUrl).origin,
  ).toString();

interface WorkspaceRow {
  id: string;
  organization_id: string;
  platform: ChatPlatform;
  tenant_id: string;
  team_id: string | null;
  name: string;
  token_sealed: string | null;
  scopes: string[];
  created_at: Date;
  created_by_actor_id: string;
}
const workspaceColumns = sql`id, organization_id, platform, tenant_id, team_id, name, token_sealed, scopes, created_at, created_by_actor_id`;

/** The bot scopes a Slack workspace needs for previews of a pasted case link (wave 7, CMP-7). */
const PREVIEW_SCOPES = ["links:read", "links:write"];

/**
 * The session Organization's live workspace on a platform: any, or the one whose tenant, or whose
 * workspace, is among `tenantIds` (a person signed in from a workspace of an Enterprise
 * organization names the workspace; a press names the organization).
 */
export const liveWorkspace = (tx: Tx, input: { platform: ChatPlatform; tenantIds?: string[] }) =>
  one<WorkspaceRow>(
    tx,
    sql`SELECT ${workspaceColumns} FROM chat_workspaces
         WHERE platform = ${input.platform} AND revoked_at IS NULL
           ${input.tenantIds ? sql`AND (tenant_id = ANY(${textArray(input.tenantIds)}) OR team_id = ANY(${textArray(input.tenantIds)}))` : sql``}
         ORDER BY created_at, id LIMIT 1`,
  );

const openToken = async (
  kms: KmsPort,
  workspace: Pick<WorkspaceRow, "organization_id" | "platform" | "tenant_id"> & {
    token_sealed: string;
  },
): Promise<ChatAccess> => ({
  token: await unseal(kms, z.string(), workspace.token_sealed, tokenContext(workspace)),
});

/**
 * What a call to the platform for an account in `tenantId` acts with: Teams needs nothing; Slack,
 * the token of the live workspace the Organization added for that tenant, or null when there is
 * none, so nothing is sent.
 */
export async function accessFor(
  tx: Tx,
  kms: KmsPort,
  platform: ChatPlatform,
  tenantId: string,
): Promise<{ access?: ChatAccess; workspaceId?: string } | null> {
  if (platform !== "slack") return {};
  const workspace = await liveWorkspace(tx, { platform, tenantIds: [tenantId] });
  if (!workspace?.token_sealed) return null;
  const sealed = { ...workspace, token_sealed: workspace.token_sealed };
  return { access: await openToken(kms, sealed), workspaceId: workspace.id };
}

/**
 * Ends a workspace whose token the platform says no longer works (`access_revoked`: the app
 * removed, or the token ended at Slack): no Actor removed it, so none is named, and its members
 * stay connected, so adding it again resumes their cards.
 */
export async function workspaceLost(
  tx: Tx,
  scope: Scope,
  input: { workspaceId: string; said: string },
): Promise<void> {
  const ended = await one<{ id: string }>(
    tx,
    sql`UPDATE chat_workspaces SET revoked_at = ${scope.now}, token_sealed = NULL
         WHERE id = ${input.workspaceId} AND revoked_at IS NULL RETURNING id`,
  );
  if (ended)
    await audit(tx, scope, {
      kind: "chat_workspace.lost",
      actorId: null,
      channel: "system",
      subjectKind: "chat_workspace",
      subjectId: ended.id,
      detail: { said: input.said.slice(0, 500) },
    });
}

/** Workspaces as the API answers them, each with who added it by name. */
async function asRows(tx: Tx, found: WorkspaceRow[]): Promise<contracts.ChatWorkspaceRow[]> {
  const names = await actorNames(tx, [...new Set(found.map((r) => r.created_by_actor_id))]);
  return found.map((r) => ({
    id: r.id,
    platform: r.platform,
    tenant_id: r.tenant_id,
    name: r.name,
    created_at: r.created_at.toISOString(),
    added_by: names[r.created_by_actor_id] ?? null,
    needs_update: r.platform === "slack" && !PREVIEW_SCOPES.every((s) => r.scopes.includes(s)),
  }));
}

const listChatWorkspaces = implement(contracts.listChatWorkspaces, {
  scope: "organization",
  async handler(ctx, input) {
    // By the id the server mints, which is creation order.
    const found = await pagedRowsBy<WorkspaceRow>(
      ctx.tx,
      input,
      { name: contracts.listChatWorkspaces.name, direction: "asc", keys: [idKey(sql`id`)] },
      (p) =>
        sql`SELECT ${workspaceColumns} FROM chat_workspaces WHERE revoked_at IS NULL AND ${p.after} ${p.tail}`,
    );
    return {
      slack: ctx.ports.chat?.slack !== undefined,
      items: await asRows(ctx.tx, found.items),
      next_cursor: found.next_cursor,
    };
  },
});

/** Why an Add to Slack's return does not add the workspace. */
const stateRefused =
  "This Add to Slack link has expired or is not yours. Choose Add to Slack again in settings.";

/**
 * The workspace a return from Add to Slack names: its state checked against the caller first, then
 * its code exchanged with Slack, before the transaction opens, so a slow Slack holds no lock. With
 * the state's nonce, which the add keeps so the state works once.
 */
async function grantOf(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<{ grant: ChatWorkspaceGrant; nonce: string }> {
  const oauth = deps.ports.chat?.slack?.oauth;
  if (!oauth) throw notFound("This deployment does not use Slack.");
  const state = await unsealState(deps.ports.kms, input.state, deps.clock.now());
  if (
    state?.kind !== "install" ||
    // A state sealed for another platform's callback is not this one's.
    state.platform !== "slack" ||
    state.actor_id !== caller.actor.id ||
    state.organization_id !== caller.session.organizationId
  )
    throw invalid(stateRefused);
  const grant = await oauth.install({
    code: input.code,
    redirectUri: oauthReturn(deps.publicUrl, "install"),
  });
  return { grant, nonce: state.nonce };
}

/** Refused: the platform's workspace is another Organization's (static review C-1). */
const claimedElsewhere = (name: string) =>
  new ServiceError(
    "conflict",
    `${name} is already added to another OfRecord organization. An admin there must remove it first.`,
  );

/**
 * Adds the workspace, or takes the newest token for one this Organization already added. A tenant
 * is claimed across every Organization by the database's unique index, which row-level security
 * does not hide: an insert another Organization's live row stops is refused, and one this
 * Organization's racing return made first is updated instead.
 */
async function claimWorkspace(
  ctx: OperationContext,
  grant: ChatWorkspaceGrant,
  input: { sealed: string; nonce: string },
): Promise<(WorkspaceRow & { added: boolean }) | undefined> {
  const update = () =>
    one<WorkspaceRow & { added: boolean }>(
      ctx.tx,
      sql`UPDATE chat_workspaces SET name = ${grant.name}, scopes = ${textArray(grant.scopes)}, token_sealed = ${input.sealed},
            state_nonce = ${input.nonce}
           WHERE platform = 'slack' AND tenant_id = ${grant.tenantId} AND revoked_at IS NULL
          RETURNING ${workspaceColumns}, false AS added`,
    );
  const updated = await update();
  if (updated) return updated;
  try {
    return await ctx.tx.transaction((sp) =>
      one<WorkspaceRow & { added: boolean }>(
        sp,
        sql`INSERT INTO chat_workspaces (id, organization_id, platform, tenant_id, team_id, enterprise_id, name, scopes, token_sealed,
              state_nonce, created_at, updated_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, 'slack', ${grant.tenantId}, ${grant.teamId ?? null}, ${grant.enterpriseId ?? null},
              ${grant.name}, ${textArray(grant.scopes)}, ${input.sealed}, ${input.nonce}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
            RETURNING ${workspaceColumns}, true AS added`,
      ),
    );
  } catch (error) {
    if (databaseCode(error) !== "23505") throw error;
    if (databaseConstraint(error)?.includes("nonce")) throw invalid(stateRefused);
    // This Organization's other return won the insert; anything else is another Organization's.
    const raced = await update();
    if (raced) return raced;
    throw claimedElsewhere(grant.name);
  }
}

const addChatWorkspace = implement(contracts.addChatWorkspace, {
  scope: "organization",
  prepare: grantOf,
  async handler(ctx, _input, prepared: { grant: ChatWorkspaceGrant; nonce: string }) {
    const { grant, nonce } = prepared;
    // A state works once (exploratory X-N9): a return replayed with it adds nothing again.
    const replayed = await one(
      ctx.tx,
      sql`SELECT 1 FROM chat_workspaces WHERE state_nonce = ${nonce}`,
    );
    if (replayed) throw invalid(stateRefused);
    const sealed = await seal(
      ctx.ports.kms,
      grant.token,
      tokenContext({
        organization_id: ctx.session.organizationId,
        platform: "slack",
        tenant_id: grant.tenantId,
      }),
    );
    const found = await claimWorkspace(ctx, grant, { sealed, nonce });
    if (!found) throw notFound();
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_workspace.added",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_workspace",
      subjectId: found.id,
      detail: {
        platform: "slack",
        tenant_id: grant.tenantId,
        name: grant.name,
        scopes: grant.scopes,
        ...(found.added ? {} : { token_replaced: true }),
      },
    });
    const [row] = await asRows(ctx.tx, [found]);
    return row as contracts.ChatWorkspaceRow;
  },
});

const removeChatWorkspace = implement(contracts.removeChatWorkspace, {
  scope: "organization",
  async handler(ctx, input) {
    const ended = await one<{ id: string; platform: ChatPlatform; tenant_id: string }>(
      ctx.tx,
      sql`UPDATE chat_workspaces SET revoked_at = ${ctx.now}, revoked_by_actor_id = ${ctx.actor.id}
           WHERE id = ${input.chat_workspace_id} AND revoked_at IS NULL RETURNING id, platform, tenant_id`,
    );
    if (!ended) throw notFound("That workspace was not found.");
    const disconnected = await rows<{ id: string; platform: ChatPlatform }>(
      ctx.tx,
      sql`UPDATE chat_identities SET revoked_at = ${ctx.now}
           WHERE platform = ${ended.platform} AND tenant_id = ${ended.tenant_id} AND revoked_at IS NULL RETURNING id, platform`,
    );
    await closeCardsAsSystem(ctx.tx, scopeOf(ctx), disconnected);
    // Its token is ended at Slack after this commits, by a job, so a slow Slack never holds the write.
    await revokeWorkspaceToken.enqueue(ctx.tx, scopeOf(ctx), { workspace_id: ended.id });
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "chat_workspace.removed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "chat_workspace",
      subjectId: ended.id,
      detail: { platform: ended.platform, disconnected: disconnected.length },
    });
    return { id: ended.id, deleted: true as const };
  },
});

/**
 * Ends a removed workspace's token at the platform and clears it (Slack's `auth.revoke`), so the
 * app is gone from the workspace and nothing OfRecord holds can post there again.
 */
const revokeWorkspaceToken = defineJobKind({
  name: "chat-revoke-workspace-token",
  payload: z.object({ workspace_id: z.string() }),
  key: (p) => `chat-revoke:${p.workspace_id}`,
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const oauth = worker.deps.ports.chat?.slack?.oauth;
    const sealed = await worker.transaction((ctx) =>
      one<Pick<WorkspaceRow, "organization_id" | "platform" | "tenant_id" | "token_sealed">>(
        ctx.tx,
        sql`SELECT organization_id, platform, tenant_id, token_sealed FROM chat_workspaces
             WHERE id = ${job.payload.workspace_id} AND revoked_at IS NOT NULL`,
      ),
    );
    if (!sealed?.token_sealed) return;
    const held = { ...sealed, token_sealed: sealed.token_sealed };
    if (oauth) await oauth.revoke(await openToken(worker.deps.ports.kms, held));
    await worker.transaction((ctx) =>
      ctx.tx.execute(
        sql`UPDATE chat_workspaces SET token_sealed = NULL WHERE id = ${job.payload.workspace_id}`,
      ),
    );
  },
  // Raised to whoever removed it, since the token still works at Slack until it is ended there.
  async failure(ctx, job) {
    const found = await one<{ name: string }>(
      ctx.tx,
      sql`SELECT name FROM chat_workspaces WHERE id = ${job.payload.workspace_id}`,
    );
    const name = found?.name ?? "a Slack workspace";
    return {
      title: jobFailure.name("Removing OfRecord from Slack", name),
      what: `end its access to ${name} at Slack`,
    };
  },
});

export const chatWorkspaceOperations = [listChatWorkspaces, addChatWorkspace, removeChatWorkspace];
export const chatWorkspaceJobKinds = [revokeWorkspaceToken];
