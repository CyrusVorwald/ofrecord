import { randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { type DelegatedSignIn, isPortError, type KmsPort } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AuditKind } from "../audit/log.ts";
import { audit } from "../audit/log.ts";
import { invalid } from "../errors.ts";
import { sha256Base64Url } from "../hash.ts";
import { runAs, runInContext } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/**
 * A person's own read-only grants at a provider (docs/data-model.md, `account_connections`): their
 * calendar (ADR 0018, section 9) and their mailbox for context (ADR 0014, section 7), one mechanism.
 * Connecting signs them in with the authorization code flow and PKCE, the state and verifier sealed
 * through the KMS port and good for ten minutes, once; the refresh token is kept sealed, bound to
 * the person, the provider, the purpose, the Organization, and its row, and read only to serve that person's own request.
 */
export type AccountPurpose = "calendar" | "context";

const STATE_MINUTES = 10;
const statePurpose = (purpose: AccountPurpose) => ({ purpose: `${purpose}-connect` });
/**
 * What a refresh token is sealed bound to: its purpose, person, provider, Organization, and its own
 * row (static review N-seal), so a sealed token copied to another row or Organization does not open.
 */
const tokenContext = (
  purpose: AccountPurpose,
  actorId: string,
  row: Pick<ConnectionRow, "id" | "organization_id" | "provider">,
) => ({
  purpose: `${purpose}-token`,
  actor_id: actorId,
  provider: row.provider,
  organization_id: row.organization_id,
  connection_id: row.id,
});

/** A refresh token sealed for its row. */
export const sealToken = (
  kms: KmsPort,
  purpose: AccountPurpose,
  actorId: string,
  row: Pick<ConnectionRow, "id" | "organization_id" | "provider">,
  refreshToken: string,
) => seal(kms, refreshToken, tokenContext(purpose, actorId, row));

const ConnectState = z.object({
  organization_id: z.string(),
  actor_id: z.string(),
  provider: z.string(),
  verifier: z.string(),
  nonce: z.string(),
  expires_at: z.number(),
  /** What the connect is for beyond its purpose: the app a mailbox is read for. */
  detail: z.string().optional(),
  /** The scopes asked, where fewer than the sign-in's own; the code is redeemed for them. */
  scopes: z.array(z.string()).optional(),
});
type ConnectState = z.infer<typeof ConnectState>;

/** A value sealed through the KMS port under `context`, as text. */
export async function seal(kms: KmsPort, value: unknown, context: Record<string, string>) {
  const sealed = await kms.encrypt({
    plaintext: new TextEncoder().encode(JSON.stringify(value)),
    context,
  });
  return Buffer.from(sealed).toString("base64url");
}

/** What `seal` sealed, under the same context; refused by the KMS port otherwise. */
export async function unseal(kms: KmsPort, sealed: string, context: Record<string, string>) {
  const plain = await kms.decrypt({
    ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
    context,
  });
  return JSON.parse(new TextDecoder().decode(plain)) as unknown;
}

export interface ConnectionRow {
  id: string;
  organization_id: string;
  provider: string;
  account: string;
  /** The account's own id at the provider (Entra's object id), where it signs one. */
  subject: string | null;
  /** The provider's tenant the account signed in from (Entra's), where it names one. */
  tenant_id: string | null;
  token_sealed: string;
  scopes: string[];
  created_at: Date;
}

/** The person's live grants for a purpose, by provider. */
export const liveConnections = (
  tx: Tx,
  actorId: string,
  purpose: AccountPurpose,
): Promise<ConnectionRow[]> =>
  rows<ConnectionRow>(
    tx,
    sql`SELECT id, organization_id, provider, account, subject, tenant_id, token_sealed, scopes, created_at FROM account_connections
         WHERE actor_id = ${actorId} AND purpose = ${purpose} AND revoked_at IS NULL ORDER BY provider`,
  );

/** Where the browser goes to grant the read: the provider's page, with sealed state. */
export async function startConnect(
  ctx: OperationContext,
  input: {
    purpose: AccountPurpose;
    signIn: DelegatedSignIn;
    redirectUri: string;
    detail?: string;
    /** The Organization's own tenant at the provider, where it has one, so no other signs in. */
    tenant?: string | null;
    /** The scopes to ask, where fewer than the sign-in's own (N-scopes). */
    scopes?: readonly string[];
  },
): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const state: ConnectState = {
    organization_id: ctx.session.organizationId,
    actor_id: ctx.actor.id,
    provider: input.signIn.provider,
    verifier,
    nonce: uuidv7(),
    expires_at: ctx.now.getTime() + STATE_MINUTES * 60_000,
    ...(input.detail ? { detail: input.detail } : {}),
    ...(input.scopes ? { scopes: [...input.scopes] } : {}),
  };
  const [me] = await rows<{ email: string }>(
    ctx.tx,
    sql`SELECT email FROM members WHERE actor_id = ${ctx.actor.id}`,
  );
  return input.signIn.authorizeUrl({
    state: await seal(ctx.ports.kms, state, statePurpose(input.purpose)),
    challenge: sha256Base64Url(verifier),
    redirectUri: input.redirectUri,
    ...(me?.email ? { loginHint: me.email } : {}),
    ...(input.tenant ? { tenant: input.tenant } : {}),
    ...(input.scopes ? { scopes: input.scopes } : {}),
  });
}

/** Why a provider's return does not connect. */
const expiredFor = (purpose: AccountPurpose) =>
  `This ${purpose === "calendar" ? "calendar" : "account"} sign-in has expired or is not yours. Choose Connect again.`;

/**
 * The provider's return: the state checked against the signed-in caller, the code exchanged with
 * the verifier it sealed, and the refresh token kept sealed, replacing any live grant for the same
 * provider and purpose; a state works once (its nonce is unique). Answers the state's provider and
 * detail.
 */
export async function finishConnect(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
  how: {
    purpose: AccountPurpose;
    signInOf: (state: {
      provider: string;
      detail?: string | undefined;
    }) => DelegatedSignIn | undefined;
    redirectUri: string;
    audit: Extract<AuditKind, `${string}.connected`>;
    /**
     * The Organization's own tenant at a provider whose accounts have one (Microsoft's): an
     * account of no other connects (static review SB-6).
     */
    tenantOf?: (ctx: OperationContext, provider: string) => Promise<string | null>;
  },
): Promise<{ provider: string; detail?: string }> {
  const now = deps.clock.now();
  const expired = expiredFor(how.purpose);
  const state = ConnectState.safeParse(
    await unseal(deps.ports.kms, input.state, statePurpose(how.purpose)).catch(() => null),
  ).data;
  if (
    !state ||
    state.expires_at <= now.getTime() ||
    state.actor_id !== caller.actor.id ||
    state.organization_id !== caller.session.organizationId
  )
    throw invalid(expired);
  const signIn = how.signInOf(state);
  if (!signIn) throw invalid(expired);
  const grant = await signIn
    .exchange({
      code: input.code,
      verifier: state.verifier,
      redirectUri: how.redirectUri,
      ...(state.scopes ? { scopes: state.scopes } : {}),
    })
    .catch((error: unknown) => {
      if (isPortError(error, "invalid_input")) throw invalid(expired);
      throw error;
    });
  const connectionId = uuidv7();
  const sealed = await sealToken(
    deps.ports.kms,
    how.purpose,
    caller.actor.id,
    {
      id: connectionId,
      organization_id: caller.session.organizationId,
      provider: state.provider,
    },
    grant.refreshToken,
  );
  await runInContext(
    deps,
    caller,
    { auditSubject: { kind: "operation", detail: { operation: how.audit } } },
    async (ctx) => {
      // A state works once: its nonce names the connection it made.
      const used = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM account_connections WHERE state_nonce = ${state.nonce}`,
      );
      if (used) throw invalid(expired);
      const tenant = how.tenantOf ? await how.tenantOf(ctx, state.provider) : null;
      if (grant.tenantId !== undefined && grant.tenantId !== tenant)
        throw invalid(
          tenant
            ? "Sign in with an account of your organization's Microsoft tenant."
            : "Your organization has not connected its Microsoft tenant. Ask an administrator.",
        );
      await ctx.tx.execute(
        sql`UPDATE account_connections SET revoked_at = ${ctx.now}, token_sealed = NULL
             WHERE actor_id = ${ctx.actor.id} AND provider = ${state.provider} AND purpose = ${how.purpose}
               AND revoked_at IS NULL`,
      );
      await ctx.tx.execute(
        sql`INSERT INTO account_connections (id, organization_id, actor_id, provider, purpose, account,
              token_sealed, scopes, state_nonce, subject, tenant_id, created_by_actor_id)
            VALUES (${connectionId}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${state.provider}, ${how.purpose},
              ${grant.account.slice(0, 320)}, ${sealed}, ${textArray(grant.scopes)}, ${state.nonce},
              ${grant.subject ?? null}, ${grant.tenantId ?? null}, ${ctx.actor.id})`,
      );
      await audit(ctx.tx, scopeOf(ctx), {
        kind: how.audit,
        actorId: ctx.actor.id,
        channel: ctx.channel,
        detail: {
          provider: state.provider,
          account: grant.account,
          scopes: grant.scopes,
          ...(state.detail ? { source: state.detail } : {}),
        },
      });
    },
  );
  return { provider: state.provider, ...(state.detail ? { detail: state.detail } : {}) };
}

/** Ends a grant: its token cleared, its row kept. */
export async function endConnection(tx: Tx, id: string, now: Date): Promise<void> {
  await tx.execute(
    sql`UPDATE account_connections SET revoked_at = ${now}, token_sealed = NULL WHERE id = ${id}`,
  );
}

/** The refresh token a grant holds, unsealed for its owner's own request. */
export async function refreshTokenOf(
  kms: KmsPort,
  purpose: AccountPurpose,
  actorId: string,
  row: Pick<ConnectionRow, "id" | "organization_id" | "provider" | "token_sealed">,
): Promise<string> {
  return String(await unseal(kms, row.token_sealed, tokenContext(purpose, actorId, row)));
}

/** Keeps the refresh token the provider rotated to. */
export async function keepRotated(
  tx: Tx,
  kms: KmsPort,
  purpose: AccountPurpose,
  actorId: string,
  row: Pick<ConnectionRow, "id" | "organization_id" | "provider">,
  refreshToken: string,
): Promise<void> {
  const sealed = await sealToken(kms, purpose, actorId, row, refreshToken);
  await tx.execute(
    sql`UPDATE account_connections SET token_sealed = ${sealed} WHERE id = ${row.id} AND revoked_at IS NULL`,
  );
}

/**
 * Ends the caller's live grant at its provider before it is forgotten, where the provider has a way
 * to (static review N-revoke): Google's revocation endpoint. Entra has none for one refresh token,
 * so there the grant is only forgotten, and lapses after 90 days unused. Best effort, before the
 * transaction: a provider that fails does not keep the person connected.
 */
export async function revokeAtProvider(
  deps: ServiceDeps,
  caller: CallerContext,
  purpose: AccountPurpose,
  signIn: DelegatedSignIn | undefined,
  operation: string,
): Promise<void> {
  if (!signIn?.revoke) return;
  const row = await runAs(deps, caller, operation, async (ctx) =>
    (await liveConnections(ctx.tx, ctx.actor.id, purpose)).find(
      (c) => c.provider === signIn.provider,
    ),
  );
  if (!row) return;
  const token = await refreshTokenOf(deps.ports.kms, purpose, caller.actor.id, row).catch(
    () => null,
  );
  if (token) await signIn.revoke(token).catch(() => undefined);
}

/** Ends every grant of a person, as removing them as a Member does: their tokens cleared. */
export async function endConnectionsOf(tx: Tx, actorId: string, now: Date): Promise<number> {
  const ended = await tx.execute(
    sql`UPDATE account_connections SET revoked_at = ${now}, token_sealed = NULL
         WHERE actor_id = ${actorId} AND revoked_at IS NULL`,
  );
  return ended.rowCount ?? 0;
}

/**
 * Ends the caller's live grant at `provider` for `purpose`, audited as `auditKind` with the
 * provider, as disconnecting a calendar or a context account does; nothing when none is live.
 */
export async function disconnect(
  ctx: OperationContext,
  purpose: AccountPurpose,
  provider: string,
  auditKind: AuditKind,
): Promise<void> {
  const live = (await liveConnections(ctx.tx, ctx.actor.id, purpose)).find(
    (c) => c.provider === provider,
  );
  if (!live) return;
  await endConnection(ctx.tx, live.id, ctx.now);
  await audit(ctx.tx, scopeOf(ctx), {
    kind: auditKind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    detail: { provider },
  });
}
