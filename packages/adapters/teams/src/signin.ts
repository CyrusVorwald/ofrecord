import {
  authorizationUrl,
  type DelegatedSignIn,
  idTokenClaims,
  PortError,
  textOf,
  tokenGrant,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";

/**
 * A person's own read-only grant on the Teams app's registration (docs/deployment-profiles.md,
 * Teams transcripts and calendars): the authorization code flow with PKCE against the cloud's
 * sign-in host for any work account (`organizations`), with the delegated scopes the caller names
 * and nothing that writes. Their calendar and their mailbox each ask for their own scopes.
 */
export interface MicrosoftSignInOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
}

const SIGN_IN = "Microsoft sign-in service";

export function microsoftSignIn(
  options: MicrosoftSignInOptions,
  scopes: readonly string[],
): DelegatedSignIn & {
  /** An access token for the grant, the refresh token Entra rotated to, and its account, when said. */
  refresh(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken: string;
    account: string | null;
    /** The person's Entra tenant, from the ID token's `tid`. */
    tenantId: string | null;
    expiresInMs: number;
  }>;
} {
  const { cloud, appId, appSecret } = options;
  const authority = `${cloud.loginEndpoint}/organizations/oauth2/v2.0`;
  // The Organization's own tenant where it has one, so Entra signs in no account of another
  // (static review SB-6); the code is redeemed at `organizations`, which takes any tenant's.
  const authorizeAt = (tenant: string | undefined) =>
    tenant
      ? `${cloud.loginEndpoint}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`
      : `${authority}/authorize`;
  const scope = scopes.join(" ");
  const client = { client_id: appId, client_secret: appSecret, scope };
  return {
    provider: "microsoft",
    scopes,

    authorizeUrl: ({ state, challenge, redirectUri, loginHint, tenant, scopes: asked }) =>
      authorizationUrl(authorizeAt(tenant), {
        client_id: appId,
        response_type: "code",
        redirect_uri: redirectUri,
        response_mode: "query",
        scope: asked ? asked.join(" ") : scope,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        login_hint: loginHint,
      }),

    async exchange({ code, verifier, redirectUri, scopes: asked }) {
      const answered = await tokenGrant(
        `${authority}/token`,
        {
          ...client,
          // The code is redeemed for the scopes its sign-in asked, or a subset (Entra requires it).
          scope: asked ? asked.join(" ") : scope,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        SIGN_IN,
        "code",
      );
      const claims = idTokenClaims(answered.id_token);
      const account = textOf(claims.email) ?? textOf(claims.preferred_username);
      const refreshToken = textOf(answered.refresh_token);
      if (!(account && refreshToken))
        throw new PortError("provider_error", "The Microsoft sign-in service answered no account.");
      // The account's tenant and its object id, which never changes: what the caller checks and keeps.
      const subject = textOf(claims.oid);
      const tenantId = textOf(claims.tid);
      return {
        account,
        refreshToken,
        scopes: String(answered.scope ?? (asked ? asked.join(" ") : scope)).split(" "),
        ...(subject ? { subject } : {}),
        ...(tenantId ? { tenantId } : {}),
      };
    },

    async refresh(refreshToken) {
      const answered = await tokenGrant(
        `${authority}/token`,
        { ...client, grant_type: "refresh_token", refresh_token: refreshToken },
        SIGN_IN,
        "refresh",
      );
      const accessToken = textOf(answered.access_token);
      if (!accessToken)
        throw new PortError("provider_error", "The Microsoft sign-in service answered no token.");
      const claims = idTokenClaims(answered.id_token);
      return {
        accessToken,
        refreshToken: textOf(answered.refresh_token) ?? refreshToken,
        account: textOf(claims.email) ?? textOf(claims.preferred_username) ?? null,
        tenantId: textOf(claims.tid) ?? null,
        expiresInMs:
          typeof answered.expires_in === "number" ? answered.expires_in * 1000 : 3_600_000,
      };
    },
  };
}
