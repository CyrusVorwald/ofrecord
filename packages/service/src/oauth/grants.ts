import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import {
  actors,
  members,
  oauthClients,
  oauthGrants,
  oauthRetiredTokens,
} from "@ofrecord/db/schema";
import type { KmsPort } from "@ofrecord/ports";
import { and, eq, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { hashSecret, newSecret } from "../auth/secrets.ts";
import { sameBytes, sha256Base64Url } from "../hash.ts";
import type { ActingActor } from "../registry/definition.ts";
import { seal, unseal } from "../sealed.ts";
import { type BoundSession, type Tx, withSession } from "../session/index.ts";
import { redirectAllowed } from "./clients.ts";

/**
 * A Member's connection of an allowed client (ADR 0013, section 9; docs/security.md, OAuth): an
 * authorization code bound to PKCE, the redirect URI, and the resource, used once; then an access
 * token and a refresh token, each random and stored as its hash. The connection belongs to one
 * Organization and one Member, the Member the client acts as. It is one token family (RFC 9700,
 * section 4.14.2): spending the code and each rotation are a conditional update, so of two racing
 * uses one wins and the other ends the connection, and any refresh token it replaced coming back
 * ends it too, but for one grace: the refresh token a rotation replaced, presented again by the
 * same client within 30 seconds, as a lost answer or two refreshes at once send it, is given that
 * rotation's pair again, never a third (DECISIONS.md). A refresh token unused for 30 days lapses,
 * and none renews past 90 days from the sign-in, after which the person connects again.
 */
const CODE_SECONDS = 5 * 60;
const GRACE_SECONDS = 30;
const ACCESS_SECONDS = 60 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
const FAMILY_SECONDS = 90 * 24 * 60 * 60;

export type OAuthScope = (typeof oauthGrants.scope.enumValues)[number];

const clientColumns = {
  id: oauthClients.id,
  client_id: oauthClients.clientId,
  kind: oauthClients.kind,
  name: oauthClients.name,
  slug: oauthClients.slug,
  access: oauthClients.access,
  redirect_uris: oauthClients.redirectUris,
  api_version: oauthClients.apiVersion,
};

/** A live allowlist entry of the session's Organization, by the condition given, or undefined. */
const liveClient = async (tx: Tx, which: SQL) => {
  const [found] = await tx
    .select(clientColumns)
    .from(oauthClients)
    .where(and(which, isNull(oauthClients.revokedAt)));
  return found;
};

/** An allowed client as the token path reads it. */
export type AllowedClient = NonNullable<Awaited<ReturnType<typeof liveClient>>>;

/** The live allowlist entry for a client id in the session's Organization, or undefined. */
export const allowedClient = (tx: Tx, clientId: string) =>
  liveClient(tx, eq(oauthClients.clientId, clientId));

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
    await tx.insert(oauthGrants).values({
      id,
      organizationId: session.organizationId,
      oauthClientId: input.client.id,
      actorId: session.actorId,
      scope: input.scope,
      resource: input.resource,
      redirectUri: input.redirectUri,
      codeHash: hashSecret(code),
      codeChallenge: input.codeChallenge,
      codeExpiresAt: expires,
      createdAt: input.now,
      updatedAt: input.now,
      createdByActorId: session.actorId,
    });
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

const grantColumns = {
  id: oauthGrants.id,
  organization_id: oauthGrants.organizationId,
  oauth_client_id: oauthGrants.oauthClientId,
  actor_id: oauthGrants.actorId,
  scope: oauthGrants.scope,
  resource: oauthGrants.resource,
  redirect_uri: oauthGrants.redirectUri,
  code_hash: oauthGrants.codeHash,
  code_challenge: oauthGrants.codeChallenge,
  code_expires_at: oauthGrants.codeExpiresAt,
  code_used_at: oauthGrants.codeUsedAt,
  access_hash: oauthGrants.accessHash,
  access_expires_at: oauthGrants.accessExpiresAt,
  refresh_hash: oauthGrants.refreshHash,
  refresh_expires_at: oauthGrants.refreshExpiresAt,
  revoked_at: oauthGrants.revokedAt,
  created_at: oauthGrants.createdAt,
};

/** A rotation's pair as its grace keeps it, sealed to its connection and the token it replaced. */
const gracePair = z.object({ access_token: z.string(), refresh_token: z.string() });
const graceContext = (grantId: string, replacedHash: string) => ({
  purpose: "oauth_grace",
  oauth_grant: grantId,
  replaced: replacedHash,
});
/** A rotation's grace, cleared: once its 30 seconds pass, and when its connection ends. */
const noGrace = { graceHash: null, graceAnswer: null, graceUntil: null };

/** A connection ended at `now`, its grace cleared with it, as every way of ending one writes it. */
export const endedAt = (now: Date) => ({ revokedAt: now, ...noGrace });

/** The connection a secret's hash names, found before any Actor is bound, as a session is. */
const grantByHash = (db: Db, hash: string) =>
  withSession(db, { oauthSecretHash: hash }, async (tx) => {
    const [found] = await tx
      .select(grantColumns)
      .from(oauthGrants)
      .where(
        or(
          eq(oauthGrants.codeHash, hash),
          eq(oauthGrants.accessHash, hash),
          eq(oauthGrants.refreshHash, hash),
        ),
      );
    return found;
  });

type GrantRow = NonNullable<Awaited<ReturnType<typeof grantByHash>>>;

/** The connection a refresh token it replaced belonged to, and its Member, or undefined. */
const retiredByHash = (db: Db, hash: string) =>
  withSession(db, { oauthSecretHash: hash }, async (tx) => {
    const [found] = await tx
      .select({
        oauth_grant_id: oauthRetiredTokens.oauthGrantId,
        organization_id: oauthRetiredTokens.organizationId,
        created_by_actor_id: oauthRetiredTokens.createdByActorId,
      })
      .from(oauthRetiredTokens)
      .where(eq(oauthRetiredTokens.tokenHash, hash));
    return found;
  });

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
  return sameBytes(Buffer.from(sha256Base64Url(verifier)), Buffer.from(challenge));
}

/** The client and Member a connection stands on, both still live, read under its own session. */
async function standing(tx: Tx, grant: GrantRow, now: Date) {
  const client = await liveClient(tx, eq(oauthClients.id, grant.oauth_client_id));
  const [member] = await tx
    .select({ id: members.id, email: members.email, display_name: actors.displayName })
    .from(members)
    .innerJoin(actors, eq(actors.id, members.actorId))
    .where(
      and(
        eq(members.actorId, grant.actor_id),
        eq(members.status, "active"),
        isNull(actors.disabledAt),
      ),
    );
  if (!client || !member || grant.revoked_at) return null;
  if (grant.refresh_expires_at && grant.refresh_expires_at.getTime() <= now.getTime()) return null;
  if (familyEnds(grant).getTime() <= now.getTime()) return null;
  return { client, member };
}

/** When the connection's last refresh token lapses, however often it renewed. */
const familyEnds = (grant: GrantRow) =>
  new Date(grant.created_at.getTime() + FAMILY_SECONDS * 1000);

/** A new pair of tokens. */
const newPair = () => ({ access_token: newSecret(), refresh_token: newSecret() });

/**
 * Rotates both tokens of a connection to `pair` and answers them, provided what was presented is
 * still what the connection holds: its unspent code, or its current refresh token, which is then
 * retired into the family, the pair kept for its grace as `sealed`, sealed before the transaction
 * so a slow KMS holds no row (review N3). Null when another use got there first.
 */
async function rotate(
  tx: Tx,
  grant: GrantRow,
  now: Date,
  pair: { access_token: string; refresh_token: string },
  presented: { kind: "code" } | { kind: "refresh"; hash: string; sealed: string },
) {
  const { access_token: access, refresh_token: refresh } = pair;
  const accessExpires = new Date(now.getTime() + ACCESS_SECONDS * 1000);
  const refreshExpires = new Date(
    Math.min(now.getTime() + REFRESH_SECONDS * 1000, familyEnds(grant).getTime()),
  );
  // The rotation that spends the code stamps `code_used_at`; a refresh leaves it as it was.
  const still =
    presented.kind === "code"
      ? isNull(oauthGrants.codeUsedAt)
      : and(eq(oauthGrants.refreshHash, presented.hash), isNotNull(oauthGrants.codeUsedAt));
  // A code's exchange keeps no grace: a code presented twice ends the connection.
  const grace =
    presented.kind === "code"
      ? noGrace
      : {
          graceHash: presented.hash,
          graceAnswer: presented.sealed,
          graceUntil: new Date(now.getTime() + GRACE_SECONDS * 1000),
        };
  const won = await tx
    .update(oauthGrants)
    .set({
      accessHash: hashSecret(access),
      accessExpiresAt: accessExpires,
      refreshHash: hashSecret(refresh),
      refreshExpiresAt: refreshExpires,
      ...grace,
      ...(presented.kind === "code" ? { codeUsedAt: now } : {}),
    })
    .where(and(eq(oauthGrants.id, grant.id), isNull(oauthGrants.revokedAt), still))
    .returning({ id: oauthGrants.id });
  if (won.length === 0) return null;
  if (presented.kind === "refresh")
    await tx.insert(oauthRetiredTokens).values({
      id: uuidv7(),
      organizationId: grant.organization_id,
      oauthGrantId: grant.id,
      tokenHash: presented.hash,
      createdAt: now,
      createdByActorId: grant.actor_id,
    });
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

/**
 * Ends a connection whose code or replaced refresh token came back, or whose code or refresh token
 * two requests raced to use: someone else may hold it (RFC 6749, sections 4.1.2 and 10.4; RFC 9700,
 * section 4.14.2). Recorded once, by the request that ended it.
 */
async function revokeReplayed(
  db: Db,
  grant: { id: string; session: BoundSession },
  now: Date,
  what: "code" | "refresh_token",
) {
  await withSession(db, grant.session, async (tx) => {
    const ended = await tx
      .update(oauthGrants)
      .set(endedAt(now))
      .where(and(eq(oauthGrants.id, grant.id), isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id });
    if (ended.length === 0) return;
    await audit(
      tx,
      { ...grant.session, now },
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

const replayed = (grant: GrantRow) => ({ id: grant.id, session: sessionOf(grant) });

/**
 * The pair the last rotation answered, given again when the refresh token it replaced comes back
 * from the same client within its grace and the connection still stands; audited as such. Another
 * resource is refused as a refresh refuses it. Null otherwise, which the caller treats as a replay.
 */
async function inGrace(
  db: Db,
  kms: KmsPort,
  grant: { id: string; session: BoundSession },
  hash: string,
  input: { clientId: string; resource: string | undefined; now: Date },
): Promise<TokenAnswer | null> {
  const graceOf = (tx: Tx) =>
    tx
      .select({
        ...grantColumns,
        grace_hash: oauthGrants.graceHash,
        grace_answer: oauthGrants.graceAnswer,
        grace_until: oauthGrants.graceUntil,
      })
      .from(oauthGrants)
      .where(eq(oauthGrants.id, grant.id));
  // Read, then unsealed with no transaction open, so a slow KMS holds no row (review N3).
  const [seen] = await withSession(db, grant.session, graceOf);
  if (!seen?.grace_answer || !seen.grace_until) return null;
  if (seen.grace_hash !== hash || seen.grace_until.getTime() <= input.now.getTime()) return null;
  // Another resource is refused as a refresh refuses it, the connection left standing.
  if (input.resource !== undefined && input.resource !== seen.resource)
    return refuse("invalid_target", "That refresh token is for another resource.");
  const sealed = seen.grace_answer;
  const pair = await unseal(kms, gracePair, sealed, graceContext(seen.id, hash)).catch(() => null);
  if (!pair) return null;
  return withSession(db, grant.session, async (tx) => {
    // Under the row's lock, still the same grace of a connection that stands.
    const [row] = await graceOf(tx).for("update");
    if (row?.grace_answer !== sealed || !row.grace_until || !row.access_expires_at) return null;
    if (row.grace_until.getTime() <= input.now.getTime()) return null;
    const live = await standing(tx, row, input.now);
    if (!live || live.client.client_id !== input.clientId) return null;
    await audit(
      tx,
      { ...grant.session, now: input.now },
      {
        kind: "oauth.refresh_reused_in_grace",
        actorId: null,
        channel: "api",
        subjectKind: "oauth_grant",
        subjectId: row.id,
        detail: {},
      },
    );
    return {
      ok: true as const,
      tokens: {
        ...pair,
        token_type: "Bearer" as const,
        expires_in: Math.max(
          0,
          Math.floor((row.access_expires_at.getTime() - input.now.getTime()) / 1000),
        ),
        scope: row.scope,
      },
    };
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
  const usedTwice = async () => {
    await revokeReplayed(db, replayed(grant), input.now, "code");
    return refuse("invalid_grant", "That code was already used.");
  };
  if (grant.code_used_at) return usedTwice();
  if (grant.code_expires_at.getTime() <= input.now.getTime())
    return refuse("invalid_grant", "That code has expired. Sign in again.");
  if (input.resource !== undefined && input.resource !== grant.resource)
    return refuse("invalid_target", "That code is for another resource.");
  if (grant.redirect_uri !== input.redirectUri)
    return refuse("invalid_grant", "The redirect URI is not the one the code was issued for.");
  if (!pkceMatches(input.codeVerifier, grant.code_challenge))
    return refuse("invalid_grant", "The code verifier does not match.");
  const answer = await withSession(db, sessionOf(grant), async (tx) => {
    const live = await standing(tx, grant, input.now);
    if (!live) return refuse("invalid_grant", "This connection is no longer allowed.");
    if (live.client.client_id !== input.clientId)
      return refuse("invalid_grant", "That code was issued to another client.");
    if (!redirectAllowed(live.client.redirect_uris, input.redirectUri))
      return refuse("invalid_grant", "The redirect URI is not the client's.");
    return rotate(tx, grant, input.now, newPair(), { kind: "code" });
  });
  return answer ?? usedTwice();
}

/**
 * The refresh token grant (RFC 6749 section 6): both tokens rotate; a replaced one used again ends
 * the connection, but within its grace from the same client, which is given the same pair again.
 */
export async function refreshTokens(
  db: Db,
  kms: KmsPort,
  input: { refreshToken: string; clientId: string; resource: string | undefined; now: Date },
): Promise<TokenAnswer> {
  const hash = hashSecret(input.refreshToken);
  const usedTwice = async (grant: { id: string; session: BoundSession }) => {
    await revokeReplayed(db, grant, input.now, "refresh_token");
    return refuse("invalid_grant", "That refresh token was already used. Sign in again.");
  };
  const grant = await grantByHash(db, hash);
  if (!grant) {
    const retired = await retiredByHash(db, hash);
    if (!retired) return refuse("invalid_grant", "That refresh token is not valid.");
    const family = {
      id: retired.oauth_grant_id,
      session: { organizationId: retired.organization_id, actorId: retired.created_by_actor_id },
    };
    return (await inGrace(db, kms, family, hash, input)) ?? usedTwice(family);
  }
  if (grant.refresh_hash !== hash)
    return refuse("invalid_grant", "That refresh token is not valid.");
  if (input.resource !== undefined && input.resource !== grant.resource)
    return refuse("invalid_target", "That refresh token is for another resource.");
  // Sealed for its grace before the transaction, so a slow KMS holds no row (review N3).
  const pair = newPair();
  const sealed = await seal(kms, pair, graceContext(grant.id, hash));
  const answer = await withSession(db, sessionOf(grant), async (tx) => {
    const live = await standing(tx, grant, input.now);
    if (!live)
      return refuse("invalid_grant", "This connection is no longer allowed. Sign in again.");
    if (live.client.client_id !== input.clientId)
      return refuse("invalid_grant", "That refresh token was issued to another client.");
    return rotate(tx, grant, input.now, pair, { kind: "refresh", hash, sealed });
  });
  // A rotation lost to another use of the same token: the winner's pair, within its grace.
  return (
    answer ?? (await inGrace(db, kms, replayed(grant), hash, input)) ?? usedTwice(replayed(grant))
  );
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

/**
 * Token revocation (RFC 7009): ends the connection either token belongs to, only when the client
 * revoking is the one it was issued to (section 2.1), as the MCP SDK's reference server
 * authenticates the client before its provider revokes. A token of another client, an unknown
 * one, or a code ends nothing and is answered the same, so the answer says nothing of whose a
 * token is (section 2.2).
 */
export async function revokeToken(
  db: Db,
  input: { token: string; clientId: string; now: Date },
): Promise<void> {
  const hash = hashSecret(input.token);
  const grant = await grantByHash(db, hash);
  if (!grant || (grant.access_hash !== hash && grant.refresh_hash !== hash)) return;
  await withSession(db, sessionOf(grant), (tx) =>
    tx
      .update(oauthGrants)
      .set(endedAt(input.now))
      .from(oauthClients)
      .where(
        and(
          eq(oauthGrants.id, grant.id),
          isNull(oauthGrants.revokedAt),
          eq(oauthClients.id, oauthGrants.oauthClientId),
          eq(oauthClients.clientId, input.clientId),
        ),
      ),
  );
}
