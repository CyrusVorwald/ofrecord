import { boundedFetch, type Clock, PortError } from "@ofrecord/ports";
import {
  createLocalJWKSet,
  decodeProtectedHeader,
  errors,
  type JSONWebKeySet,
  jwtVerify,
} from "jose";
import type { TeamsCloud } from "./cloud.ts";

/**
 * The check of every inbound request (ADR 0018, section 3, "Every call into OfRecord is
 * verified"; https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication,
 * "Connector to bot"): a bearer JWT, RS256, signed by a key from the cloud's OpenID metadata,
 * issued by the cloud's Bot Connector, for this app, within its lifetime and five minutes' skew,
 * and naming the same `serviceUrl` as the activity. Nothing in the body is read before it passes.
 * It authenticates Microsoft's connector; the person inside is Teams' assertion, which the core
 * records as such.
 */

/** Keys are read again after a day, as Microsoft asks, or when a token names one not yet known. */
const KEYS_TTL_MS = 24 * 60 * 60 * 1000;
/** A token naming an unknown key reads the keys again at most this often. */
const REFETCH_MS = 5 * 60 * 1000;
const SKEW_SECONDS = 5 * 60;
const TIMEOUT_MS = 5000;

const refused = (why: string) =>
  new PortError("invalid_token", `The request to Teams was refused: ${why}.`);

/** A URL compared as Microsoft compares it: no trailing slash, host in lower case. */
const sameEndpoint = (a: string, b: string) => {
  const norm = (u: string) => {
    const url = URL.parse(u);
    return url
      ? `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`
      : u;
  };
  return norm(a) === norm(b);
};

export interface Verifier {
  /** Refuses with `invalid_token`; answers the endpoint the token names once it holds. */
  verify(authorization: string | undefined): Promise<string>;
}

/** Refuses an activity whose endpoint is not the one its verified token names. */
export function sameServiceUrl(named: string, serviceUrl: string | undefined): void {
  if (!serviceUrl || !sameEndpoint(named, serviceUrl))
    throw refused("its token names another endpoint than its activity");
}

export function verifier(options: { cloud: TeamsCloud; appId: string; clock: Clock }): Verifier {
  const { cloud, appId, clock } = options;
  let keys: { set: ReturnType<typeof createLocalJWKSet>; at: number } | undefined;

  async function readKeys(now: number) {
    const metadata = JSON.parse(
      await boundedFetch(
        cloud.openIdMetadataUrl,
        {},
        { who: "Teams key service", timeoutMs: TIMEOUT_MS },
      ),
    ) as { jwks_uri?: unknown };
    if (typeof metadata.jwks_uri !== "string") throw refused("its key service named no keys");
    const set = JSON.parse(
      await boundedFetch(
        metadata.jwks_uri,
        {},
        { who: "Teams key service", timeoutMs: TIMEOUT_MS },
      ),
    ) as JSONWebKeySet;
    keys = { set: createLocalJWKSet(set), at: now };
    return keys.set;
  }

  const check = async (token: string, set: ReturnType<typeof createLocalJWKSet>) =>
    jwtVerify(token, set, {
      issuer: cloud.tokenIssuer,
      audience: appId,
      algorithms: ["RS256"],
      clockTolerance: SKEW_SECONDS,
      currentDate: clock.now(),
    });

  /** The token, once its key set holds it; a key rotated in since the keys were read is read once more. */
  async function payloadOf(token: string): Promise<Record<string, unknown>> {
    const now = clock.now().getTime();
    const fresh = keys && now - keys.at < KEYS_TTL_MS ? keys.set : await readKeys(now);
    try {
      return (await check(token, fresh)).payload;
    } catch (error) {
      const rotated =
        error instanceof errors.JWKSNoMatchingKey && keys && now - keys.at >= REFETCH_MS;
      if (!rotated) throw refused(reason(error));
    }
    try {
      return (await check(token, await readKeys(now))).payload;
    } catch (again) {
      throw refused(reason(again));
    }
  }

  return {
    async verify(authorization) {
      const named = (await payloadOf(bearerOf(authorization))).serviceurl;
      if (typeof named !== "string") throw refused("its token names no endpoint");
      return named;
    },
  };
}

/** The bearer token, refused before any key is read for it unless it is a JWT signed as Teams signs. */
function bearerOf(authorization: string | undefined): string {
  const token = /^Bearer ([A-Za-z0-9_\-.]+)$/.exec(authorization ?? "")?.[1];
  if (!token) throw refused("it carried no bearer token");
  let alg: unknown;
  try {
    alg = decodeProtectedHeader(token).alg;
  } catch {
    throw refused("its token could not be read");
  }
  if (alg !== "RS256") throw refused("its token is not signed as Teams signs");
  return token;
}

/** Why jose refused a token, in a few plain words, never the token. */
function reason(error: unknown): string {
  if (error instanceof errors.JWTExpired) return "its token has expired";
  if (error instanceof errors.JWTClaimValidationFailed)
    return `its token's ${error.claim} does not match`;
  if (error instanceof errors.JWKSNoMatchingKey)
    return "its token was signed by a key Teams does not publish";
  if (error instanceof errors.JWSSignatureVerificationFailed)
    return "its token's signature does not verify";
  return "its token could not be read";
}
