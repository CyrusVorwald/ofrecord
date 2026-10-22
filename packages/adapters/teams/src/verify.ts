import { type Clock, PortError, textOf, vendorClient } from "@ofrecord/ports";
import { decodeProtectedHeader, errors, type JSONWebKeySet, type JWK, jwtVerify } from "jose";
import type { TeamsCloud } from "./cloud.ts";
import { type HeldKeys, heldKeys } from "./keys.ts";

/**
 * The check of every inbound request (ADR 0014, section 3, "Every call into OfRecord is
 * verified"; https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication,
 * "Connector to bot"): a bearer JWT, RS256, signed by a key from the cloud's OpenID metadata,
 * issued by the cloud's Bot Connector, for this app, within its lifetime and five minutes' skew,
 * and naming the same `serviceUrl` as the activity. Nothing in the body is read before it passes.
 * It authenticates Microsoft's connector; the person inside is Teams' assertion, which the core
 * records as such.
 */

const SKEW_SECONDS = 5 * 60;
const TIMEOUT_MS = 5000;

/** Microsoft's key service; a refusal of it is `provider_error`, never a token that does not hold. */
const keyService = vendorClient({
  who: "Teams key service",
  timeoutMs: TIMEOUT_MS,
  refusal: () => "provider_error",
});

const refused = (why: string, cause?: unknown) =>
  new PortError("invalid_token", `The request to Teams was refused: ${why}.`, { cause });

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
  /**
   * Refuses with `invalid_token`; answers the endpoint the token names once it holds. A token
   * signed by a key Microsoft endorses only for other channels (Web Chat, Direct Line) is refused,
   * as Bot Framework refuses it (`jwtTokenExtractor.js`, the endorsement check).
   */
  verify(authorization: string | undefined): Promise<string>;
}

/** Refuses an activity whose endpoint is not the one its verified token names. */
export function sameServiceUrl(named: string, serviceUrl: string | undefined): void {
  if (!serviceUrl || !sameEndpoint(named, serviceUrl))
    throw refused("its token names another endpoint than its activity");
}

/** The only channel a Teams bot answers; a key endorsed for others alone does not sign for it. */
export const TEAMS_CHANNEL = "msteams";

/** A published key with the channels Microsoft endorses it for, which `createLocalJWKSet` drops. */
type EndorsedKey = JWK & { endorsements?: unknown };

/** Whether the key that signed a token may sign for Teams: no endorsements, or `msteams` among them. */
function endorsedForTeams(raw: HeldKeys["raw"], kid: string | undefined): boolean {
  const endorsements = (raw as EndorsedKey[]).find((k) => k.kid === kid)?.endorsements;
  if (!Array.isArray(endorsements) || endorsements.length === 0) return true;
  return endorsements.includes(TEAMS_CHANNEL);
}

export function verifier(options: {
  cloud: TeamsCloud;
  appId: string;
  clock: Clock;
  log: (message: string) => void;
}): Verifier {
  const { cloud, appId, clock, log } = options;
  /** Microsoft's keys for the cloud, by its OpenID metadata. */
  const withKeys = heldKeys({
    who: "Teams key service",
    clock,
    log,
    async read() {
      const jwksUri = textOf((await keyService.ok(cloud.openIdMetadataUrl)).json().jwks_uri);
      if (!jwksUri) throw new PortError("provider_error", "The Teams key service named no keys.");
      return (await keyService.ok(jwksUri)).json() as unknown as JSONWebKeySet;
    },
  });

  /** The token's claims once it verifies against `held`; refused with jose's reason as the cause. */
  const check = async (token: string, held: HeldKeys) => {
    let verified: Awaited<ReturnType<typeof jwtVerify>>;
    try {
      verified = await jwtVerify(token, held.set, {
        issuer: cloud.tokenIssuer,
        audience: appId,
        algorithms: ["RS256"],
        clockTolerance: SKEW_SECONDS,
        currentDate: clock.now(),
      });
    } catch (error) {
      throw refused(reason(error), error);
    }
    if (!endorsedForTeams(held.raw, verified.protectedHeader.kid))
      throw refused("its token was signed by a key not endorsed for Teams");
    return verified.payload;
  };

  return {
    async verify(authorization) {
      const token = bearerOf(authorization);
      const named = (await withKeys((held) => check(token, held))).serviceurl;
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
