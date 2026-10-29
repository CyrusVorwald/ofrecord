import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { errors, importJWK, type JWTPayload, jwtVerify } from "jose";
import { audit } from "../audit/log.ts";
import { hashSecret, newSecret } from "../auth/secrets.ts";
import { databaseCode } from "../errors.ts";
import { sameBytes } from "../hash.ts";
import { windowLimiter } from "../limiter.ts";
import type { ActingActor, AppCaller } from "../registry/definition.ts";
import { type BoundSession, one, type Tx, withSession } from "../session/index.ts";
import { grantOf } from "./gate.ts";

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
  uninstalled_at: Date | null;
  disabled_at: Date | null;
}

/** The Installation a client id names, found before any Actor is bound. */
const byClientId = (db: Db, clientId: string) =>
  withSession(db, { installationClientId: clientId }, (tx) =>
    one<InstallationCredential>(
      tx,
      sql`SELECT i.id, i.organization_id, i.actor_id, i.slug, i.name, i.secret_hash, i.public_key, i.api_version,
                 i.uninstalled_at, NULL::timestamptz AS disabled_at
            FROM installations i WHERE i.client_id = ${clientId}`,
    ),
  );

type Refusal = {
  ok: false;
  error: "invalid_client" | "invalid_grant" | "invalid_scope" | "invalid_request" | "slow_down";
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

/** jose's word for the claim a check failed on, as the refusal sentence says it. */
const claimRefusals: Record<string, string> = {
  iss: "The assertion names another client.",
  sub: "The assertion names another client.",
  aud: "The assertion is for another audience.",
  exp: "The assertion has expired.",
  nbf: "The assertion is not valid yet.",
  iat: "The assertion needs an iat, the time it was made.",
  jti: "The assertion needs a jti, used once.",
};

/**
 * Why a client assertion does not hold, or its `jti`: verified by jose (RFC 7523; RFC 8725 asks for
 * a maintained library) under the Installation's key, ES256 for a P-256 key and RS256 for an RSA
 * one and nothing else, so `none` and a swapped algorithm fail; for this client, here, now. jose
 * checks `iat` only against a maximum age from now, so two rules stay here: it was not made in the
 * future, and it lives at most 10 minutes from when it was made (static review B10; RFC 7523,
 * section 3, lets a server refuse an assertion issued too far in the past).
 */
async function assertionRefusal(
  assertion: string,
  key: Record<string, string>,
  clientId: string,
  audience: readonly string[],
  now: Date,
): Promise<string | { jti: string }> {
  const alg = key.kty === "EC" ? "ES256" : "RS256";
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(assertion, await importJWK(key, alg), {
      algorithms: [alg],
      issuer: clientId,
      subject: clientId,
      audience: [...audience],
      clockTolerance: LEEWAY_SECONDS,
      requiredClaims: ["exp", "jti", "iat"],
      currentDate: now,
    }));
  } catch (error) {
    if (error instanceof errors.JWTClaimValidationFailed || error instanceof errors.JWTExpired)
      return claimRefusals[error.claim] ?? "The assertion's signature does not verify.";
    if (error instanceof errors.JOSEError) return "The assertion's signature does not verify.";
    throw error;
  }
  const seconds = Math.floor(now.getTime() / 1000);
  // jose checks only that jti is present; its type is checked here.
  const { exp, iat, jti } = claims as { exp: number; iat: number; jti: unknown };
  if (iat > seconds + LEEWAY_SECONDS) return "The assertion says it was made in the future.";
  if (
    exp > seconds + ASSERTION_SECONDS + LEEWAY_SECONDS ||
    exp - iat > ASSERTION_SECONDS + LEEWAY_SECONDS
  )
    return "An assertion lives at most 10 minutes.";
  if (typeof jti !== "string" || jti.length < 8 || jti.length > 200)
    return claimRefusals.jti as string;
  return { jti };
}

/** What every App token begins with, so `/oauth/revoke` can tell one from a connection's. */
const APP_TOKEN_PREFIX = "apptoken_";

/** Whether `token` is an App's, by its prefix; whether it is live is `resolveInstallationToken`'s. */
export const isAppToken = (token: string) => token.startsWith(APP_TOKEN_PREFIX);

/**
 * An assertion's `iss`, read without trusting it, to find the client when the request names none
 * (RFC 7523, section 3, lets `client_id` be left out); the assertion is verified against that
 * client after, so a forged `iss` finds a key it was not signed with.
 */
function assertionIssuer(assertion: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(assertion.split(".")[1] ?? "", "base64url").toString());
    return typeof claims?.iss === "string" ? claims.iss : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Failed token requests per client, counted for a minute: past ten, a failed proof is answered
 * slow_down and unrecorded until the minute is over, so an unauthenticated endpoint cannot be made
 * to write audit rows without limit (static review B9), while a valid proof still gets its token
 * (quality H-4). Each request costs one indexed lookup and one hash compare or signature check, as
 * an unknown id already does. Only an Installation's own failures count. Kept in the process, the
 * one that serves `/oauth/token`. Not keyed by source address: `proxyHops` is set only where
 * sign-up is offered, and behind a proxy every caller would share its address.
 */
const failures = windowLimiter(10, 60_000);
/** The longest client id looked up: far above an issued one's 28 characters. */
const CLIENT_ID_MAX = 255;
const notInstalled = () => refuse("invalid_client", "That client is not an installed app.");
const slowed = failures.slowed;
const failed = failures.count;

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
  /** Whether a refusal writes its audit row: not while the client is slowed. */
  record: boolean,
): Promise<{ jti: string | null } | Refusal> {
  const refused = async (reason: string, description: string) => {
    if (record) await refusedAudit(db, installation, reason, input.now);
    return refuse("invalid_client", description);
  };
  if (input.assertion === undefined) {
    const matches =
      input.clientSecret !== undefined &&
      sameBytes(Buffer.from(hashSecret(input.clientSecret)), Buffer.from(installation.secret_hash));
    return matches ? { jti: null } : refused("secret", "The client secret is not this app's.");
  }
  if (!installation.public_key)
    return refused("no_public_key", "This app has no public key to check an assertion with.");
  const said = await assertionRefusal(
    input.assertion,
    installation.public_key,
    input.clientId,
    input.audience,
    input.now,
  );
  return typeof said === "string" ? refused(said, said) : said;
}

/** Stores a new token for the Installation; a `jti` already used refuses it. */
async function storeToken(
  db: Db,
  installation: InstallationCredential,
  input: { jti: string | null; operations: string[] | null; now: Date },
): Promise<string | null> {
  const token = `${APP_TOKEN_PREFIX}${newSecret()}`;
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

/**
 * The Installation a request names and its proof, or the refusal: an unknown or uninstalled
 * client, or a proof that does not hold, each failure counted, and slow_down for one past ten
 * failures a minute.
 */
async function authenticated(
  db: Db,
  asked: {
    /** The client the request names; absent, the assertion's `iss`. */
    clientId?: string | undefined;
    clientSecret?: string | undefined;
    assertion?: string | undefined;
    audience: readonly string[];
    now: Date;
  },
): Promise<
  | { installation: InstallationCredential; proof: { jti: string | null }; clientId: string }
  | Refusal
> {
  // A `client_id` the request names must be the assertion's client too (RFC 7521, section 4.2):
  // the assertion is verified with this id as its issuer and subject.
  const clientId =
    asked.clientId ?? (asked.assertion ? assertionIssuer(asked.assertion) : undefined);
  if (!clientId) return refuse("invalid_client", "Name the client and prove it.");
  const input = { ...asked, clientId };
  // An unknown client id is answered at once and never counted: it checks no secret and writes no
  // row, and a client id is no secret (RFC 6749, section 2.2), so the limiter holds only the ids of
  // real Installations, which no caller can mint (runtime audit R2-2). An issued id is `app_` and 24
  // characters, so a longer one is not looked up.
  if (input.clientId.length > CLIENT_ID_MAX) return notInstalled();
  const installation = await byClientId(db, input.clientId);
  if (!installation || installation.uninstalled_at) return notInstalled();
  // A valid proof is never refused, so no one who knows a client id can lock its App out (quality
  // H-4). Past ten failures a minute a failed proof is answered slow_down with no audit row, so the
  // endpoint still writes rows without limit to no one.
  const slow = slowed(input.clientId, input.now);
  const proof = await proven(db, installation, input, !slow);
  if ("ok" in proof) {
    if (slow) return slowDown();
    failed(input.clientId, input.now);
    return proof;
  }
  return { installation, proof, clientId };
}

const slowDown = () =>
  refuse("slow_down", "Too many failed requests for this app. Try again in a minute.");

/** The client credentials grant for an Installation (RFC 6749 section 4.4; RFC 7523 section 2.2). */
export async function issueInstallationToken(
  db: Db,
  input: {
    clientId?: string | undefined;
    clientSecret?: string | undefined;
    assertion?: string | undefined;
    scope?: string | undefined;
    /** The token endpoint and the issuer: what an assertion's `aud` may name. */
    audience: readonly string[];
    now: Date;
  },
): Promise<Issued | Refusal> {
  const proved = await authenticated(db, input);
  if ("ok" in proved) return proved;
  const { installation, proof, clientId } = proved;
  const granted = await withSession(db, sessionOf(installation), (tx) =>
    grantOf(tx, installation.id),
  );
  const operations = askedOperations(input.scope, granted);
  if (operations?.length === 0)
    return refuse("invalid_scope", "The scope names an operation this app was not granted.");
  const token = await storeToken(db, installation, { jti: proof.jti, operations, now: input.now });
  if (!token) {
    // A replay is a failure like any other: counted, and recorded only while not slowed.
    if (slowed(clientId, input.now)) return slowDown();
    failed(clientId, input.now);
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

/** The token row a bearer secret names, found by its hash before any Actor is bound. */
const tokenByHash = (db: Db, token: string) =>
  withSession(db, { installationTokenHash: hashSecret(token) }, (tx) =>
    one<TokenRow>(
      tx,
      sql`SELECT installation_id, organization_id, created_by_actor_id, operations, expires_at, revoked_at
            FROM installation_tokens WHERE token_hash = ${hashSecret(token)}`,
    ),
  );

/** The token a bearer secret names, checked on every request: unexpired, unrevoked, its App live. */
export async function resolveInstallationToken(
  db: Db,
  token: string,
  now: Date,
): Promise<ResolvedAppToken | null> {
  if (!isAppToken(token)) return null;
  const found = await tokenByHash(db, token);
  if (!found || found.revoked_at || found.expires_at.getTime() <= now.getTime()) return null;
  return withSession(
    db,
    { organizationId: found.organization_id, actorId: found.created_by_actor_id },
    async (tx) => {
      const resolved = await standing(tx, found);
      if (resolved) await noteUse(tx, token, now);
      return resolved;
    },
  );
}

/** Keeps when a token was last used, at most once a minute, for the App's page (parity P-B2). */
const noteUse = (tx: Tx, token: string, now: Date) =>
  tx.execute(
    sql`UPDATE installation_tokens SET last_used_at = ${now}
         WHERE token_hash = ${hashSecret(token)}
           AND (last_used_at IS NULL OR last_used_at < ${new Date(now.getTime() - 60_000)})`,
  );

/**
 * Revokes one App token (RFC 7009, static review B5), the others of its App working on. The
 * Installation proves itself as at the token endpoint (RFC 7009, section 2.1: a confidential client
 * authenticates); a proof that fails answers its refusal; a token that is not this App's, or no
 * token at all, changes nothing and the caller is told nothing.
 */
export async function revokeInstallationToken(
  db: Db,
  input: {
    token: string;
    clientId?: string | undefined;
    clientSecret?: string | undefined;
    assertion?: string | undefined;
    audience: readonly string[];
    now: Date;
  },
): Promise<{ ok: true } | Refusal> {
  const proved = await authenticated(db, input);
  if ("ok" in proved) return proved;
  const { installation } = proved;
  await revokeOwn(db, input.token, installation.id, input.now);
  return { ok: true };
}

/** Revokes `token` when it is the Installation's own and still live. */
async function revokeOwn(db: Db, token: string, installationId: string, now: Date) {
  if (!isAppToken(token)) return;
  const found = await tokenByHash(db, token);
  if (!found || found.revoked_at || found.installation_id !== installationId) return;
  await withSession(
    db,
    { organizationId: found.organization_id, actorId: found.created_by_actor_id },
    (tx) =>
      tx.execute(
        sql`UPDATE installation_tokens SET revoked_at = ${now} WHERE token_hash = ${hashSecret(token)} AND revoked_at IS NULL`,
      ),
  );
}

/** The token's Installation and App Actor, both live, read in its Organization. */
async function standing(tx: Tx, token: TokenRow): Promise<ResolvedAppToken | null> {
  const i = await one<InstallationCredential>(
    tx,
    sql`SELECT i.id, i.organization_id, i.actor_id, i.slug, i.name, i.secret_hash, i.public_key, i.api_version,
               i.uninstalled_at, a.disabled_at
          FROM installations i JOIN actors a ON a.id = i.actor_id WHERE i.id = ${token.installation_id}`,
  );
  if (!i || i.uninstalled_at || i.disabled_at) return null;
  const granted = await grantOf(tx, i.id);
  return {
    session: sessionOf(i),
    actor: { id: i.actor_id, kind: "app", displayName: i.name },
    channel: `app:${i.slug}`,
    app: {
      installationId: i.id,
      slug: i.slug,
      name: i.name,
      operations: token.operations ? granted.filter((o) => token.operations?.includes(o)) : granted,
      granted,
      apiVersion: i.api_version,
    },
  };
}
