import { createPublicKey, timingSafeEqual, verify } from "node:crypto";
import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { AppManifest } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { hashSecret, newSecret } from "../auth/secrets.ts";
import { databaseCode } from "../errors.ts";
import type { ActingActor, AppCaller } from "../registry/definition.ts";
import { type BoundSession, one, type Tx, withSession } from "../session/index.ts";
import { grantedOperations, resolveScopes } from "./manifest.ts";

/**
 * An Installation's own credential (ADR 0014, section 1; docs/security.md, App credentials): the
 * OAuth client credentials grant (RFC 6749, section 4.4) at `/oauth/token`, the App proving itself
 * by its client secret, or by a JSON Web Token it signs with its own key (RFC 7523, as GitHub Apps
 * sign one), which lives at most 10 minutes and is used once. Either way it gets a bearer token for
 * one hour, scoped to the Installation's Projects and Scopes, which `scope` may narrow to some of
 * its operations. Tokens are stored as their hash, and end at once when the App is uninstalled.
 */
const TOKEN_SECONDS = 60 * 60;
const ASSERTION_SECONDS = 10 * 60;
/**
 * How far a client's clock may run from OfRecord's, either way, as jose's `clockTolerance` allows
 * and GitHub's App JWT library backdates `iat` by 30 seconds for: an assertion just expired, one
 * just past the 10-minute ceiling, or one not valid until a moment ahead is still taken.
 */
const LEEWAY_SECONDS = 60;

interface InstallationCredential {
  id: string;
  organization_id: string;
  actor_id: string;
  slug: string;
  name: string;
  secret_hash: string;
  public_key: Record<string, string> | null;
  api_version: string;
  manifest: AppManifest;
  sensitive: string[];
  uninstalled_at: Date | null;
  disabled_at: Date | null;
}

/** The Installation a client id names, found before any Actor is bound. */
const byClientId = (db: Db, clientId: string) =>
  withSession(db, { installationClientId: clientId }, (tx) =>
    one<InstallationCredential>(
      tx,
      sql`SELECT i.id, i.organization_id, i.actor_id, i.slug, i.name, i.secret_hash, i.public_key, i.api_version,
                 i.manifest, i.sensitive, i.uninstalled_at, NULL::timestamptz AS disabled_at
            FROM installations i WHERE i.client_id = ${clientId}`,
    ),
  );

type Refusal = {
  ok: false;
  error: "invalid_client" | "invalid_grant" | "invalid_scope" | "invalid_request";
  description: string;
};
type Issued = {
  ok: true;
  tokens: { access_token: string; token_type: "Bearer"; expires_in: number; scope: string };
};

const refuse = (error: Refusal["error"], description: string): Refusal => ({
  ok: false,
  error,
  description,
});

const sameHash = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const decodeJson = (part: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * A client assertion's claims once its signature verifies under the Installation's key: ES256 for
 * a P-256 key, RS256 for an RSA one, and nothing else, so `none` and a swapped algorithm fail.
 */
function verifiedClaims(
  assertion: string,
  key: Record<string, string>,
): Record<string, unknown> | null {
  const parts = assertion.split(".");
  if (parts.length !== 3) return null;
  const [head, body, signature] = parts as [string, string, string];
  const header = decodeJson(head);
  const publicKey = createPublicKey({ key: key as never, format: "jwk" });
  const alg = publicKey.asymmetricKeyType === "ec" ? "ES256" : "RS256";
  if (!header || header.alg !== alg) return null;
  const ok = verify(
    "sha256",
    Buffer.from(`${head}.${body}`),
    alg === "ES256" ? { key: publicKey, dsaEncoding: "ieee-p1363" } : publicKey,
    Buffer.from(signature, "base64url"),
  );
  return ok ? decodeJson(body) : null;
}

/** Why an assertion's claims do not hold, or null with its `jti`: for this client, here, now, once. */
function claimsRefusal(
  claims: Record<string, unknown>,
  clientId: string,
  audience: readonly string[],
  now: Date,
): string | { jti: string } {
  const seconds = Math.floor(now.getTime() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== clientId || claims.sub !== clientId)
    return "The assertion names another client.";
  if (!aud.some((a) => typeof a === "string" && audience.includes(a)))
    return "The assertion is for another audience.";
  if (typeof claims.exp !== "number" || claims.exp <= seconds - LEEWAY_SECONDS)
    return "The assertion has expired.";
  if (claims.exp > seconds + ASSERTION_SECONDS + LEEWAY_SECONDS)
    return "An assertion lives at most 10 minutes.";
  if (
    claims.nbf !== undefined &&
    (typeof claims.nbf !== "number" || claims.nbf > seconds + LEEWAY_SECONDS)
  )
    return "The assertion is not valid yet.";
  if (typeof claims.jti !== "string" || claims.jti.length < 8 || claims.jti.length > 200)
    return "The assertion needs a jti, used once.";
  return { jti: claims.jti };
}

/** The operations a token asks for: all granted when none are named, refused for one not granted. */
function askedOperations(asked: string | undefined, granted: readonly string[]): string[] | null {
  const words = [...new Set((asked ?? "").split(" ").filter(Boolean))];
  if (!words.length) return null;
  return words.every((w) => granted.includes(w)) ? words.sort() : [];
}

const sessionOf = (i: InstallationCredential): BoundSession => ({
  organizationId: i.organization_id,
  actorId: i.actor_id,
});

async function refusedAudit(db: Db, i: InstallationCredential, reason: string, now: Date) {
  await withSession(db, sessionOf(i), (tx) =>
    audit(
      tx,
      { ...sessionOf(i), now },
      {
        kind: "installation.token_refused",
        actorId: null,
        channel: `app:${i.slug}`,
        subjectKind: "installation",
        subjectId: i.id,
        detail: { reason },
      },
    ),
  );
}

/**
 * How the request proves it is the Installation: its signed assertion, under its key, used once;
 * else its secret. Answers the assertion's `jti`, null for a secret, or the refusal.
 */
async function proven(
  db: Db,
  installation: InstallationCredential,
  input: {
    clientId: string;
    clientSecret?: string | undefined;
    assertion?: string | undefined;
    audience: readonly string[];
    now: Date;
  },
): Promise<{ jti: string | null } | Refusal> {
  const refused = async (reason: string, description: string) => {
    await refusedAudit(db, installation, reason, input.now);
    return refuse("invalid_client", description);
  };
  if (input.assertion === undefined) {
    const matches =
      input.clientSecret !== undefined &&
      sameHash(hashSecret(input.clientSecret), installation.secret_hash);
    return matches ? { jti: null } : refused("secret", "The client secret is not this app's.");
  }
  if (!installation.public_key)
    return refused("no_public_key", "This app has no public key to check an assertion with.");
  const claims = verifiedClaims(input.assertion, installation.public_key);
  const said = claims
    ? claimsRefusal(claims, input.clientId, input.audience, input.now)
    : "The assertion's signature does not verify.";
  return typeof said === "string" ? refused(said, said) : said;
}

/** Stores a new token for the Installation; a `jti` already used refuses it. */
async function storeToken(
  db: Db,
  installation: InstallationCredential,
  input: { jti: string | null; operations: string[] | null; now: Date },
): Promise<string | null> {
  const token = `apptoken_${newSecret()}`;
  const expires = new Date(input.now.getTime() + TOKEN_SECONDS * 1000);
  try {
    await withSession(db, sessionOf(installation), (tx) =>
      tx.execute(
        sql`INSERT INTO installation_tokens (id, organization_id, installation_id, token_hash, operations, assertion_jti,
              expires_at, created_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${installation.organization_id}, ${installation.id}, ${hashSecret(token)},
              ${input.operations ? sql`${sql.param(input.operations)}::text[]` : null}, ${input.jti}, ${expires}, ${input.now}, ${installation.actor_id})`,
      ),
    );
  } catch (error) {
    if (databaseCode(error) !== "23505") throw error;
    return null;
  }
  return token;
}

/** The client credentials grant for an Installation (RFC 6749 section 4.4; RFC 7523 section 2.2). */
export async function issueInstallationToken(
  db: Db,
  input: {
    clientId: string;
    clientSecret?: string | undefined;
    assertion?: string | undefined;
    scope?: string | undefined;
    /** The token endpoint and the issuer: what an assertion's `aud` may name. */
    audience: readonly string[];
    now: Date;
  },
): Promise<Issued | Refusal> {
  const installation = await byClientId(db, input.clientId);
  if (!installation || installation.uninstalled_at)
    return refuse("invalid_client", "That client is not an installed app.");
  const proof = await proven(db, installation, input);
  if ("ok" in proof) return proof;
  const granted = grantedOperations(resolveScopes(installation.manifest), installation.sensitive);
  const operations = askedOperations(input.scope, granted);
  if (operations?.length === 0)
    return refuse("invalid_scope", "The scope names an operation this app was not granted.");
  const token = await storeToken(db, installation, { jti: proof.jti, operations, now: input.now });
  if (!token) {
    await refusedAudit(db, installation, "assertion_replayed", input.now);
    return refuse("invalid_grant", "That assertion was already used.");
  }
  return {
    ok: true,
    tokens: {
      access_token: token,
      token_type: "Bearer",
      expires_in: TOKEN_SECONDS,
      scope: (operations ?? granted).join(" "),
    },
  };
}

/** Who an Installation's token acts as, and what it may do; null when it no longer works. */
export interface ResolvedAppToken {
  session: BoundSession;
  actor: ActingActor;
  channel: `app:${string}`;
  app: AppCaller;
}

interface TokenRow {
  installation_id: string;
  organization_id: string;
  /** The App Actor, which made the token. */
  created_by_actor_id: string;
  operations: string[] | null;
  expires_at: Date;
  revoked_at: Date | null;
}

/** The token a bearer secret names, checked on every request: unexpired, unrevoked, its App live. */
export async function resolveInstallationToken(
  db: Db,
  token: string,
  now: Date,
): Promise<ResolvedAppToken | null> {
  if (!token.startsWith("apptoken_")) return null;
  const found = await withSession(db, { installationTokenHash: hashSecret(token) }, (tx) =>
    one<TokenRow>(
      tx,
      sql`SELECT installation_id, organization_id, created_by_actor_id, operations, expires_at, revoked_at
            FROM installation_tokens WHERE token_hash = ${hashSecret(token)}`,
    ),
  );
  if (!found || found.revoked_at || found.expires_at.getTime() <= now.getTime()) return null;
  return withSession(
    db,
    { organizationId: found.organization_id, actorId: found.created_by_actor_id },
    (tx) => standing(tx, found),
  );
}

/** The token's Installation and App Actor, both live, read in its Organization. */
async function standing(tx: Tx, token: TokenRow): Promise<ResolvedAppToken | null> {
  const i = await one<InstallationCredential>(
    tx,
    sql`SELECT i.id, i.organization_id, i.actor_id, i.slug, i.name, i.secret_hash, i.public_key, i.api_version,
               i.manifest, i.sensitive, i.uninstalled_at, a.disabled_at
          FROM installations i JOIN actors a ON a.id = i.actor_id WHERE i.id = ${token.installation_id}`,
  );
  if (!i || i.uninstalled_at || i.disabled_at) return null;
  const granted = grantedOperations(resolveScopes(i.manifest), i.sensitive);
  return {
    session: sessionOf(i),
    actor: { id: i.actor_id, kind: "app", displayName: i.name },
    channel: `app:${i.slug}`,
    app: {
      installationId: i.id,
      slug: i.slug,
      name: i.name,
      operations: token.operations ? granted.filter((o) => token.operations?.includes(o)) : granted,
      apiVersion: i.api_version,
    },
  };
}
