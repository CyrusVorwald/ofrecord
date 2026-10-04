import type { Clock, IdentityClaims, IdentityPort, SignInStart } from "@ofrecord/ports";
import { type IdentityErrorCode, PortError } from "@ofrecord/ports";
import * as oauth from "oauth4webapi";

/**
 * OpenID Connect relying party: authorization code flow with PKCE, confidential client, discovery
 * cached per process. Keycloak in development; the agency or customer identity provider in the
 * boundary profiles (ADR 0006). Signature and claim validation are the library's (ADR 0007).
 */
export interface OidcOptions {
  /** Issuer identifier; discovery reads `<issuer>/.well-known/openid-configuration`. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Default `openid email profile`. */
  scopes?: string[];
  clock: Clock;
  fetch?: typeof fetch;
  /** Permit an `http://` issuer. Development only. */
  allowInsecureRequests?: boolean;
  /** How long discovery is cached. Default one hour. */
  discoveryTtlSeconds?: number;
}

const DEFAULT_SCOPES = ["openid", "email", "profile"];

function translate(error: unknown): PortError {
  if (error instanceof PortError) return error;
  if (error instanceof oauth.AuthorizationResponseError) {
    // The error code arrives on the callback URL; only a well-formed one is repeated.
    const code = /^[a-z_]{1,64}$/.test(error.error) ? ` (${error.error})` : "";
    return new PortError("provider_error", `The identity provider refused the sign-in${code}.`, {
      cause: error,
    });
  }
  if (
    error instanceof oauth.ResponseBodyError ||
    error instanceof oauth.WWWAuthenticateChallengeError
  ) {
    return new PortError("provider_error", "The identity provider refused the request.", {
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

const messages: Record<IdentityErrorCode, string> = {
  state_mismatch: "The sign-in did not match the one that was started.",
  nonce_mismatch: "The sign-in did not match the one that was started.",
  invalid_token: "The identity provider's answer could not be verified.",
  provider_error: "The identity provider refused the request.",
  discovery_failed: "The identity provider could not be reached.",
};

export function oidcIdentity(options: OidcOptions): IdentityPort {
  const issuer = new URL(options.issuer);
  const scopes = options.scopes ?? DEFAULT_SCOPES;
  const ttl = (options.discoveryTtlSeconds ?? 3600) * 1000;
  const fetchFn = options.fetch;
  const http: oauth.HttpRequestOptions<"GET" | "POST", undefined | URLSearchParams> = {
    ...(fetchFn ? { [oauth.customFetch]: (url, init) => fetchFn(url, init as RequestInit) } : {}),
    ...(options.allowInsecureRequests ? { [oauth.allowInsecureRequests]: true } : {}),
  };
  const auth = oauth.ClientSecretPost(options.clientSecret);
  const client = (): oauth.Client => ({
    client_id: options.clientId,
    // The library validates timestamps against the system clock; shift it to the injected one.
    [oauth.clockSkew]: Math.round((options.clock.now().getTime() - Date.now()) / 1000),
  });

  let cached: { server: oauth.AuthorizationServer; at: number } | undefined;
  let pending: Promise<oauth.AuthorizationServer> | undefined;
  const jwks: oauth.JWKSCacheInput = {};
  function server(): Promise<oauth.AuthorizationServer> {
    const now = options.clock.now().getTime();
    if (cached && now - cached.at < ttl) return Promise.resolve(cached.server);
    // Concurrent first calls share one discovery request; a failure is not cached.
    pending ??= (async () => {
      try {
        const response = await oauth.discoveryRequest(issuer, http);
        const found = await oauth.processDiscoveryResponse(issuer, response);
        if (!found.authorization_endpoint || !found.token_endpoint) {
          throw new PortError("discovery_failed", messages.discovery_failed);
        }
        cached = { server: found, at: options.clock.now().getTime() };
        return found;
      } catch (error) {
        throw error instanceof PortError
          ? error
          : new PortError("discovery_failed", messages.discovery_failed, { cause: error });
      } finally {
        pending = undefined;
      }
    })();
    return pending;
  }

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
      url.searchParams.set("scope", scopes.join(" "));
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
          http as oauth.TokenEndpointRequestOptions,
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
        } as oauth.ValidateSignatureOptions);
        const claims = oauth.getValidatedIdTokenClaims(result);
        if (!claims) throw new PortError("invalid_token", messages.invalid_token);
        const out: IdentityClaims = { issuer: claims.iss, subject: claims.sub };
        if (typeof result.id_token === "string") out.idToken = result.id_token;
        if (typeof claims.email === "string") out.email = claims.email;
        if (typeof claims.email_verified === "boolean") out.emailVerified = claims.email_verified;
        if (typeof claims.name === "string") out.name = claims.name;
        return out;
      } catch (error) {
        throw translate(error);
      }
    },

    async signOutUrl({ postSignOutRedirectUri }) {
      const as = await server();
      if (!as.end_session_endpoint) return null;
      const url = new URL(as.end_session_endpoint);
      url.searchParams.set("client_id", options.clientId);
      url.searchParams.set("post_logout_redirect_uri", postSignOutRedirectUri);
      return url.toString();
    },
  };
}
