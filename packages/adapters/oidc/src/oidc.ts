import type { Clock, IdentityClaims, IdentityPort, SignInStart } from "@ofrecord/ports";
import { heldToken, type IdentityErrorCode, PortError } from "@ofrecord/ports";
import * as oauth from "oauth4webapi";

/**
 * OpenID Connect relying party: authorization code flow with PKCE, confidential client, discovery
 * held per process for an hour, then served while it is read again beside the call and while a
 * read fails (RFC 5861, stale-while-revalidate and stale-if-error). Keycloak in development; the
 * agency or customer identity provider in the boundary profiles (ADR 0006). Signature and claim
 * validation are the library's (ADR 0007).
 */
export interface OidcOptions {
  /** Issuer identifier; discovery reads `<issuer>/.well-known/openid-configuration`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  clock: Clock;
  fetch?: typeof fetch;
  /** Permit an `http://` issuer. Development only. */
  allowInsecureRequests?: boolean;
}

const DISCOVERY_TTL_MS = 60 * 60 * 1000;

/** Microsoft's sign-in hosts: commercial and GCC, and the US government clouds. */
const ENTRA_HOSTS = ["login.microsoftonline.com", "login.microsoftonline.us"];

/**
 * The Entra tenant and object of a token Microsoft issued (ADR 0014, Who is signed in): `tid` and
 * `oid`, which name the person in every app of the tenant, where `sub` is per application. Only
 * from an issuer on Microsoft's sign-in hosts, so another provider's claims of the same names count
 * for nothing.
 */
export function entraOf(claims: Record<string, unknown>): IdentityClaims["entra"] {
  const host = URL.parse(String(claims.iss))?.host ?? "";
  const { tid, oid } = claims;
  if (!ENTRA_HOSTS.includes(host) || typeof tid !== "string" || typeof oid !== "string") return;
  return { tenantId: tid, objectId: oid };
}

/** The person's name: `name`, else `given_name` and `family_name` together, on one line. */
function nameOf(claims: Record<string, unknown>): string | undefined {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const name =
    text(claims.name).trim() || `${text(claims.given_name)} ${text(claims.family_name)}`.trim();
  return name.replace(/\s+/g, " ") || undefined;
}

/** What the port answers of a validated ID token: each optional claim only when well formed. */
function claimsOf(claims: oauth.IDToken, idToken: unknown): IdentityClaims {
  const out: IdentityClaims = { issuer: claims.iss, subject: claims.sub };
  if (typeof idToken === "string") out.idToken = idToken;
  if (typeof claims.email === "string") out.email = claims.email;
  if (typeof claims.email_verified === "boolean") out.emailVerified = claims.email_verified;
  const name = nameOf(claims);
  if (name) out.name = name;
  const entra = entraOf(claims);
  if (entra) out.entra = entra;
  return Object.assign(out, signInOf(claims));
}

const messages: Record<IdentityErrorCode, string> = {
  state_mismatch: "The sign-in did not match the one that was started.",
  nonce_mismatch: "The sign-in did not match the one that was started.",
  invalid_token: "The identity provider's answer could not be verified.",
  provider_error: "The identity provider refused the request.",
  unavailable: "The identity provider could not be reached.",
};

/** A status of a provider that is away rather than refusing: overloaded or failing (RFC 9110). */
const away = (status: number) => status === 429 || status >= 500;

/**
 * Whether the provider could not be reached or was not answering: a fetch that failed or timed
 * out, an answer of 5xx or 429 at the token or key-set endpoint, or a callback the provider sent
 * with `server_error` or `temporarily_unavailable` (RFC 6749, section 4.1.2.1).
 */
function unreachable(error: unknown): boolean {
  // fetch's own network failure carries no code; oauth4webapi's TypeErrors about what it was
  // handed (an ID token that does not decode, among them) carry ERR_INVALID_ARG_*, and are refusals.
  if (error instanceof TypeError) return !("code" in error);
  if (error instanceof DOMException)
    return error.name === "TimeoutError" || error.name === "AbortError";
  if (error instanceof oauth.AuthorizationResponseError)
    return error.error === "server_error" || error.error === "temporarily_unavailable";
  if (error instanceof oauth.ResponseBodyError) return away(error.status);
  return (
    error instanceof oauth.OperationProcessingError &&
    error.cause instanceof Response &&
    away(error.cause.status)
  );
}

function translate(error: unknown): PortError {
  if (error instanceof PortError) return error;
  if (unreachable(error))
    return new PortError("unavailable", messages.unavailable, { cause: error });
  if (error instanceof oauth.AuthorizationResponseError) {
    // The error code arrives on the callback URL; only a well-formed one is repeated.
    const code = /^[a-z_]{1,64}$/.test(error.error) ? ` (${error.error})` : "";
    return new PortError("provider_error", `The identity provider refused the sign-in${code}.`, {
      cause: error,
    });
  }
  if (error instanceof oauth.OperationProcessingError) {
    // The library names the claim it compared in the error's cause; no message text is read.
    const claim = (error.cause as { claim?: unknown } | undefined)?.claim;
    let code: IdentityErrorCode = "invalid_token";
    if (error.code === oauth.JWT_CLAIM_COMPARISON && claim === "nonce") code = "nonce_mismatch";
    else if (
      error.code === oauth.RESPONSE_IS_NOT_CONFORM ||
      error.code === oauth.RESPONSE_IS_NOT_JSON
    ) {
      code = "provider_error";
    }
    return new PortError(code, messages[code], { cause: error });
  }
  return new PortError("provider_error", messages.provider_error, { cause: error });
}

/** What the ID token says of how the person signed in: `amr`, `acr`, and `auth_time`, when well formed. */
function signInOf(
  claims: Record<string, unknown>,
): Pick<IdentityClaims, "authMethods" | "authContextClass" | "authTime"> {
  const out: Pick<IdentityClaims, "authMethods" | "authContextClass" | "authTime"> = {};
  const { amr, acr, auth_time: authTime } = claims;
  if (Array.isArray(amr) && amr.every((m) => typeof m === "string")) out.authMethods = amr;
  if (typeof acr === "string" && acr !== "") out.authContextClass = acr;
  if (typeof authTime === "number" && Number.isFinite(authTime))
    out.authTime = new Date(authTime * 1000);
  return out;
}

export function oidcIdentity(options: OidcOptions): IdentityPort {
  const issuer = new URL(options.issuer);
  const fetchFn = options.fetch;
  const http: oauth.HttpRequestOptions<"GET" | "POST", undefined | URLSearchParams> = {
    ...(fetchFn ? { [oauth.customFetch]: (url, init) => fetchFn(url, init as RequestInit) } : {}),
    ...(options.allowInsecureRequests ? { [oauth.allowInsecureRequests]: true } : {}),
    // Each request gets its own deadline, so a provider that accepts and never answers fails the
    // sign-in rather than holding it, and every one queued behind its discovery, open.
    signal: () => AbortSignal.timeout(10_000),
  };
  const auth = oauth.ClientSecretPost(options.clientSecret);
  const client = (): oauth.Client => ({
    client_id: options.clientId,
    // The library validates timestamps against the system clock; shift it to the injected one.
    [oauth.clockSkew]: Math.round((options.clock.now().getTime() - Date.now()) / 1000),
  });

  const jwks: oauth.JWKSCacheInput = {};
  /** Reads the provider's discovery document; any failure is `unavailable`. */
  async function discover(): Promise<oauth.AuthorizationServer> {
    try {
      const response = await oauth.discoveryRequest(issuer, http);
      const found = await oauth.processDiscoveryResponse(issuer, response);
      if (!found.authorization_endpoint || !found.token_endpoint) {
        throw new PortError("unavailable", messages.unavailable);
      }
      return found;
    } catch (error) {
      throw error instanceof PortError
        ? error
        : new PortError("unavailable", messages.unavailable, { cause: error });
    }
  }
  // A discovery document is held as a token is: fresh for an hour, then served for ever while it is
  // read again beside the call, one read at a time, a failed read paused before the next. Only a
  // process that never read one waits for discovery, and fails when it fails.
  const discovery = heldToken(
    async () => ({
      value: await discover(),
      expiresAt: options.clock.now().getTime() + DISCOVERY_TTL_MS,
    }),
    { advisoryMs: 0, mandatoryMs: Number.NEGATIVE_INFINITY, clock: options.clock },
  );
  const server = () => discovery.get();

  return {
    async beginSignIn({ redirectUri, loginHint, prompt }): Promise<SignInStart> {
      const as = await server();
      const codeVerifier = oauth.generateRandomCodeVerifier();
      const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
      const state = oauth.generateRandomState();
      const nonce = oauth.generateRandomNonce();
      const url = new URL(as.authorization_endpoint as string);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("code_challenge", codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      if (loginHint) url.searchParams.set("login_hint", loginHint);
      if (prompt) url.searchParams.set("prompt", prompt);
      return { url: url.toString(), state, nonce, codeVerifier };
    },

    async completeSignIn({ redirectUri, callbackUrl, state, nonce, codeVerifier }) {
      const as = await server();
      // The state check is the adapter's own, so the port's code does not depend on library wording.
      if (callbackUrl.searchParams.get("state") !== state) {
        throw new PortError("state_mismatch", messages.state_mismatch);
      }
      try {
        const c = client();
        const params = oauth.validateAuthResponse(as, c, callbackUrl, state);
        const response = await oauth.authorizationCodeGrantRequest(
          as,
          c,
          auth,
          params,
          redirectUri,
          codeVerifier,
          http,
        );
        const result = await oauth.processAuthorizationCodeResponse(as, c, response, {
          expectedNonce: nonce,
          requireIdToken: true,
        });
        // The library skips the ID token signature when the token arrives over TLS from the token
        // endpoint; checking it against the published keys costs one cached request and holds in
        // development, where the issuer is plain HTTP.
        await oauth.validateApplicationLevelSignature(as, response, {
          ...http,
          [oauth.jwksCache]: jwks,
        });
        const claims = oauth.getValidatedIdTokenClaims(result);
        if (!claims) throw new PortError("invalid_token", messages.invalid_token);
        return claimsOf(claims, result.id_token);
      } catch (error) {
        throw translate(error);
      }
    },

    async signOutUrl({ postSignOutRedirectUri, idTokenHint }) {
      const as = await server();
      if (!as.end_session_endpoint) return null;
      const url = new URL(as.end_session_endpoint);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("post_logout_redirect_uri", postSignOutRedirectUri);
      if (idTokenHint) url.searchParams.set("id_token_hint", idTokenHint);
      return url.toString();
    },
  };
}
