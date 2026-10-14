import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { hashSecret, newSecret } from "../auth/secrets.ts";
import type { ActingActor } from "../registry/definition.ts";
import { type BoundSession, one, type Tx, withSession } from "../session/index.ts";
import { redirectAllowed } from "./clients.ts";

/**
 * A Member's connection of an allowed client (ADR 0013, section 9; docs/security.md, OAuth): an
 * authorization code bound to PKCE, the redirect URI, and the resource, used once; then an access
 * token and a refresh token, each random and stored as its hash. The connection belongs to one
 * Organization and one Member, the Member the client acts as.
 */
const CODE_SECONDS = 5 * 60;
const ACCESS_SECONDS = 60 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;

export type OAuthScope = "read" | "read write";

/** An allowed client as the token path reads it. */
export interface AllowedClient {
  id: string;
  client_id: string;
  name: string;
  slug: string;
  access: "read" | "write";
  redirect_uris: string[];
  api_version: string;
}

const clientColumns = sql`id, client_id, name, slug, access, redirect_uris, api_version`;

/** The live allowlist entry for a client id in the session's Organization, or null. */
export const allowedClient = (tx: Tx, clientId: string) =>
  one<AllowedClient>(
    tx,
    sql`SELECT ${clientColumns} FROM oauth_clients WHERE client_id = ${clientId} AND revoked_at IS NULL`,
  );

/**
 * The scope a connection holds: what was asked, narrowed to what the allowlist entry grants, as
 * RFC 6749, section 3.3, lets a server issue less than asked and say so in the answer. No scope
 * asked is what the entry grants (a client may ask none; Claude Code does). Null for a word OfRecord
 * does not issue.
 */
export function grantedScope(
  asked: string | undefined,
  access: "read" | "write",
): OAuthScope | null {
  const words = new Set((asked ?? "").split(" ").filter(Boolean));
  for (const word of words) if (word !== "read" && word !== "write") return null;
  const wantsWrite = words.size === 0 || words.has("write");
  return wantsWrite && access === "write" ? "read write" : "read";
}

/**
 * Issues an authorization code for the signed-in Member: the caller has checked the client is on
 * the Organization's list and the redirect URI is one of its own. Answers the code, shown once.
 */
export async function issueCode(
  db: Db,
  session: BoundSession,
  input: {
    client: AllowedClient;
    scope: OAuthScope;
    resource: string;
    redirectUri: string;
    codeChallenge: string;
    now: Date;
  },
): Promise<string> {
  const code = newSecret();
  const id = uuidv7();
  const expires = new Date(input.now.getTime() + CODE_SECONDS * 1000);
  await withSession(db, session, async (tx) => {
    await tx.execute(
      sql`INSERT INTO oauth_grants (id, organization_id, oauth_client_id, actor_id, scope, resource, redirect_uri, code_hash,
            code_challenge, code_expires_at, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${session.organizationId}, ${input.client.id}, ${session.actorId}, ${input.scope}, ${input.resource},
            ${input.redirectUri}, ${hashSecret(code)}, ${input.codeChallenge}, ${expires}, ${input.now}, ${input.now}, ${session.actorId})`,
    );
    await audit(
      tx,
      { ...session, now: input.now },
      {
        kind: "oauth.connected",
        actorId: session.actorId,
        channel: "web",
        subjectKind: "oauth_grant",
        subjectId: id,
        detail: { client: input.client.slug, scope: input.scope },
      },
    );
  });
  return code;
}

interface GrantRow {
  id: string;
  organization_id: string;
  oauth_client_id: string;
  actor_id: string;
  scope: OAuthScope;
  resource: string;
  redirect_uri: string;
  code_hash: string;
  code_challenge: string;
  code_expires_at: Date;
  code_used_at: Date | null;
  access_hash: string | null;
  access_expires_at: Date | null;
  refresh_hash: string | null;
  refresh_expires_at: Date | null;
  previous_refresh_hash: string | null;
  revoked_at: Date | null;
}

/** The connection a secret's hash names, found before any Actor is bound, as a session is. */
const grantByHash = (db: Db, hash: string) =>
  withSession(db, { oauthSecretHash: hash }, (tx) =>
    one<GrantRow>(
      tx,
      sql`SELECT * FROM oauth_grants
           WHERE code_hash = ${hash} OR access_hash = ${hash} OR refresh_hash = ${hash} OR previous_refresh_hash = ${hash}`,
    ),
  );

const sessionOf = (grant: GrantRow): BoundSession => ({
  organizationId: grant.organization_id,
  actorId: grant.actor_id,
});

/** What the token endpoint answers (RFC 6749, section 5.1), `expires_in` always sent. */
interface IssuedTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: OAuthScope;
}

/** Why the token endpoint refused, as OAuth names it. */
type TokenRefusal = {
  error: "invalid_grant" | "invalid_client" | "invalid_target" | "invalid_request";
  description: string;
};

type TokenAnswer = { ok: true; tokens: IssuedTokens } | ({ ok: false } & TokenRefusal);

const refuse = (error: TokenRefusal["error"], description: string): TokenAnswer => ({
  ok: false,
  error,
  description,
});

/** PKCE S256 (RFC 7636): the verifier's SHA-256, base64url, equals the challenge, compared in constant time. */
function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/** The client and Member a connection stands on, both still live, read under its own session. */
async function standing(tx: Tx, grant: GrantRow, now: Date) {
  const client = await one<AllowedClient>(
    tx,
    sql`SELECT ${clientColumns} FROM oauth_clients WHERE id = ${grant.oauth_client_id} AND revoked_at IS NULL`,
  );
  const member = await one<{ id: string; email: string; display_name: string }>(
    tx,
    sql`SELECT m.id, m.email, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE m.actor_id = ${grant.actor_id} AND m.status = 'active' AND a.disabled_at IS NULL`,
  );
  if (!client || !member || grant.revoked_at) return null;
  if (grant.refresh_expires_at && grant.refresh_expires_at.getTime() <= now.getTime()) return null;
  return { client, member };
}

/** Rotates both tokens of a connection and answers them. */
async function rotate(tx: Tx, grant: GrantRow, now: Date, used: { codeUsed: boolean }) {
  const access = newSecret();
  const refresh = newSecret();
  const accessExpires = new Date(now.getTime() + ACCESS_SECONDS * 1000);
  const refreshExpires = new Date(now.getTime() + REFRESH_SECONDS * 1000);
  await tx.execute(
    sql`UPDATE oauth_grants SET access_hash = ${hashSecret(access)}, access_expires_at = ${accessExpires},
          refresh_hash = ${hashSecret(refresh)}, refresh_expires_at = ${refreshExpires},
          previous_refresh_hash = ${used.codeUsed ? null : grant.refresh_hash},
          code_used_at = COALESCE(code_used_at, ${now})
         WHERE id = ${grant.id}`,
  );
  return {
    ok: true as const,
    tokens: {
      access_token: access,
      token_type: "Bearer" as const,
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope: grant.scope,
    },
  };
}

/** Ends a connection whose code or replaced refresh token came back: someone else may hold it (RFC 6749 sections 4.1.2 and 10.4). */
async function revokeReplayed(db: Db, grant: GrantRow, now: Date, what: string) {
  await withSession(db, sessionOf(grant), async (tx) => {
    await tx.execute(
      sql`UPDATE oauth_grants SET revoked_at = ${now} WHERE id = ${grant.id} AND revoked_at IS NULL`,
    );
    await audit(
      tx,
      { ...sessionOf(grant), now },
      {
        kind: "oauth.replayed",
        actorId: null,
        channel: "api",
        subjectKind: "oauth_grant",
        subjectId: grant.id,
        detail: { what },
      },
    );
  });
}

/** The authorization code grant (RFC 6749 section 4.1.3, with PKCE and RFC 8707's resource). */
export async function exchangeCode(
  db: Db,
  input: {
    code: string;
    codeVerifier: string;
    clientId: string;
    redirectUri: string;
    resource: string | undefined;
    now: Date;
  },
): Promise<TokenAnswer> {
  const grant = await grantByHash(db, hashSecret(input.code));
  if (!grant || grant.code_hash !== hashSecret(input.code))
    return refuse("invalid_grant", "That code is not valid.");
  if (grant.code_used_at) {
    await revokeReplayed(db, grant, input.now, "code");
    return refuse("invalid_grant", "That code was already used.");
  }
  if (grant.code_expires_at.getTime() <= input.now.getTime())
    return refuse("invalid_grant", "That code has expired. Sign in again.");
  if (input.resource !== undefined && input.resource !== grant.resource)
    return refuse("invalid_target", "That code is for another resource.");
  if (grant.redirect_uri !== input.redirectUri)
    return refuse("invalid_grant", "The redirect URI is not the one the code was issued for.");
  if (!pkceMatches(input.codeVerifier, grant.code_challenge))
    return refuse("invalid_grant", "The code verifier does not match.");
  return withSession(db, sessionOf(grant), async (tx) => {
    const live = await standing(tx, grant, input.now);
    if (!live) return refuse("invalid_grant", "This connection is no longer allowed.");
    if (live.client.client_id !== input.clientId)
      return refuse("invalid_grant", "That code was issued to another client.");
    if (!redirectAllowed(live.client.redirect_uris, input.redirectUri))
      return refuse("invalid_grant", "The redirect URI is not the client's.");
    return rotate(tx, grant, input.now, { codeUsed: true });
  });
}

/** The refresh token grant (RFC 6749 section 6): both tokens rotate; a replaced one used again ends the connection. */
export async function refreshTokens(
  db: Db,
  input: { refreshToken: string; clientId: string; resource: string | undefined; now: Date },
): Promise<TokenAnswer> {
  const hash = hashSecret(input.refreshToken);
  const grant = await grantByHash(db, hash);
  if (!grant || grant.code_hash === hash || grant.access_hash === hash)
    return refuse("invalid_grant", "That refresh token is not valid.");
  if (grant.previous_refresh_hash === hash && grant.refresh_hash !== hash) {
    await revokeReplayed(db, grant, input.now, "refresh_token");
    return refuse("invalid_grant", "That refresh token was already used. Sign in again.");
  }
  if (input.resource !== undefined && input.resource !== grant.resource)
    return refuse("invalid_target", "That refresh token is for another resource.");
  return withSession(db, sessionOf(grant), async (tx) => {
    const live = await standing(tx, grant, input.now);
    if (!live)
      return refuse("invalid_grant", "This connection is no longer allowed. Sign in again.");
    if (live.client.client_id !== input.clientId)
      return refuse("invalid_grant", "That refresh token was issued to another client.");
    return rotate(tx, grant, input.now, { codeUsed: false });
  });
}

/** Who an access token acts as, through which client, with what scope; null when it no longer works. */
export interface ResolvedToken {
  grantId: string;
  session: BoundSession;
  actor: ActingActor;
  member: { id: string; email: string };
  client: AllowedClient;
  scope: OAuthScope;
  resource: string;
}

/**
 * The connection an access token names, checked on every request: unexpired, not revoked, its
 * client still on the Organization's list (revoking one ends every token at once), its Member
 * still active.
 */
export async function resolveAccessToken(
  db: Db,
  token: string,
  now: Date,
): Promise<ResolvedToken | null> {
  const hash = hashSecret(token);
  const grant = await grantByHash(db, hash);
  if (!grant || grant.access_hash !== hash || !grant.access_expires_at) return null;
  if (grant.access_expires_at.getTime() <= now.getTime()) return null;
  const live = await withSession(db, sessionOf(grant), (tx) => standing(tx, grant, now));
  if (!live) return null;
  return {
    grantId: grant.id,
    session: sessionOf(grant),
    actor: { id: grant.actor_id, kind: "member", displayName: live.member.display_name },
    member: { id: live.member.id, email: live.member.email },
    client: live.client,
    scope: grant.scope,
    resource: grant.resource,
  };
}

/** Token revocation (RFC 7009): ends the connection either token belongs to; answers the same for any token. */
export async function revokeToken(db: Db, token: string, now: Date): Promise<void> {
  const hash = hashSecret(token);
  const grant = await grantByHash(db, hash);
  if (!grant || (grant.access_hash !== hash && grant.refresh_hash !== hash)) return;
  await withSession(db, sessionOf(grant), (tx) =>
    tx.execute(
      sql`UPDATE oauth_grants SET revoked_at = ${now} WHERE id = ${grant.id} AND revoked_at IS NULL`,
    ),
  );
}
