import { type Clock, PortError, textOf, vendorClient } from "@ofrecord/ports";
import {
  createLocalJWKSet,
  decodeProtectedHeader,
  errors,
  type JSONWebKeySet,
  type JWK,
  jwtVerify,
} from "jose";
import type { TeamsCloud } from "./cloud.ts";

/**
 * The check of every inbound request (ADR 0014, section 3, "Every call into OfRecord is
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

interface Keys {
  set: ReturnType<typeof createLocalJWKSet>;
  raw: EndorsedKey[];
  at: number;
}

/** Whether the key that signed a token may sign for Teams: no endorsements, or `msteams` among them. */
function endorsedForTeams(raw: EndorsedKey[], kid: string | undefined): boolean {
  const endorsements = raw.find((k) => k.kid === kid)?.endorsements;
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
  let keys: Keys | undefined;
  /** One read of the keys at a time, shared by every request waiting on it. */
  let reading: Promise<Keys> | undefined;

  async function fetchKeys(now: number): Promise<Keys> {
    const jwksUri = textOf((await keyService.ok(cloud.openIdMetadataUrl)).json().jwks_uri);
    if (!jwksUri) throw new PortError("provider_error", "The Teams key service named no keys.");
    const set = (await keyService.ok(jwksUri)).json() as unknown as JSONWebKeySet;
    try {
      return { set: createLocalJWKSet(set), raw: set.keys as EndorsedKey[], at: now };
    } catch (cause) {
      throw new PortError("provider_error", "The Teams key service answered no key set.", {
        cause,
      });
    }
  }

  /**
   * The keys read again. When the key service cannot be read and keys are already held, they are
   * used as they are, as Bot Framework does (`openIdMetadata.js`), rather than failing every
   * request while Microsoft's key service is away.
   */
  function readKeys(now: number): Promise<Keys> {
    reading ??= fetchKeys(now)
      .then(
        (read) => {
          keys = read;
          return read;
        },
        (error: unknown) => {
          if (!keys) throw error;
          // Tried again in five minutes, not on every request while the service is away.
          keys = { ...keys, at: now - KEYS_TTL_MS + REFETCH_MS };
          log(
            `Teams keys could not be read again; the held keys are used. ${(error as Error).message}`,
          );
          return keys;
        },
      )
      .finally(() => {
        reading = undefined;
      });
    return reading;
  }

  /** The token's claims once it verifies against `held`; refused with jose's reason as the cause. */
  const check = async (token: string, held: Keys) => {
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

  /** The token, once its key set holds it; a key rotated in since the keys were read is read once more. */
  async function payloadOf(token: string): Promise<Record<string, unknown>> {
    const now = clock.now().getTime();
    const held = keys && now - keys.at < KEYS_TTL_MS ? keys : await readKeys(now);
    try {
      return await check(token, held);
    } catch (error) {
      const unknownKey = (error as Error).cause instanceof errors.JWKSNoMatchingKey;
      if (!unknownKey || !keys || now - keys.at < REFETCH_MS) throw error;
    }
    return check(token, await readKeys(now));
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
