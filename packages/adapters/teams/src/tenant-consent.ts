import {
  authorizationUrl,
  type Clock,
  idTokenClaims,
  PortError,
  ProviderRefusal,
  type TenantConsentPort,
  textOf,
  tokenGrant,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { appToken } from "./token.ts";

/**
 * An Organization's Microsoft tenant, claimed through its administrator's consent (static review
 * SB-1; docs/deployment-profiles.md, Microsoft 365 context and search), on the Teams app's
 * registration: Entra's admin consent page (`/organizations/v2.0/adminconsent`, for the
 * permissions the registration holds), then a sign-in to the tenant it named, whose ID token's
 * `tid` must be that tenant and whose `nonce` the one sealed, then the app's own token in that
 * tenant, which Entra gives only once the app is consented there. The tenant in the consent page's
 * return is the browser's word; the sign-in and the app's token are Entra's.
 */
export interface MicrosoftTenantConsentOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
}

const SIGN_IN = "Microsoft sign-in service";

export function microsoftTenantConsent(options: MicrosoftTenantConsentOptions): TenantConsentPort {
  const { cloud, appId, appSecret } = options;
  const at = (tenant: string) => `${cloud.loginEndpoint}/${encodeURIComponent(tenant)}`;
  return {
    consentUrl: ({ state, redirectUri }) =>
      authorizationUrl(`${at("organizations")}/v2.0/adminconsent`, {
        client_id: appId,
        scope: `${cloud.graph}/.default`,
        redirect_uri: redirectUri,
        state,
      }),

    signInUrl: ({ tenant, state, challenge, nonce, redirectUri }) =>
      authorizationUrl(`${at(tenant)}/oauth2/v2.0/authorize`, {
        client_id: appId,
        response_type: "code",
        response_mode: "query",
        redirect_uri: redirectUri,
        scope: "openid profile email",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "select_account",
      }),

    async confirm({ tenant, code, verifier, nonce, redirectUri }) {
      const answered = await tokenGrant(
        `${at(tenant)}/oauth2/v2.0/token`,
        {
          client_id: appId,
          client_secret: appSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          scope: "openid profile email",
        },
        SIGN_IN,
        "code",
      );
      const claims = idTokenClaims(answered.id_token);
      const tenantId = textOf(claims.tid);
      const subject = textOf(claims.oid);
      const account = textOf(claims.email) ?? textOf(claims.preferred_username) ?? subject;
      if (tenantId !== tenant || textOf(claims.nonce) !== nonce || !subject || !account)
        throw new PortError("invalid_input", "That sign-in was not to the tenant consented.");
      // Entra gives the app a token of its own in a tenant only once it is consented there, and
      // refuses one elsewhere with 400 (AADSTS700016, the app not found in the directory). Any other
      // failure, an outage or a timeout, says nothing of consent and keeps its own code.
      await appToken({ ...options, tenantId, scope: `${cloud.graph}/.default` })
        .get()
        .catch((error: unknown) => {
          if (!(error instanceof ProviderRefusal && error.status === 400)) throw error;
          throw new PortError("not_consented", "The app is not consented in that tenant.", {
            cause: error,
          });
        });
      return { tenantId, subject, account };
    },
  };
}
