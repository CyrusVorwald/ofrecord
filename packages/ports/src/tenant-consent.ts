/**
 * An Organization's Microsoft tenant, claimed through its administrator's consent (static review
 * SB-1; docs/deployment-profiles.md, Microsoft 365 context and search). Typing a tenant id proves
 * nothing, so an Organization claims one only by a round trip through Entra: the administrator
 * grants the app in their tenant on Entra's own admin consent page, then signs in to that tenant,
 * whose ID token names it; and the app must then get its own token there. The caller seals the
 * state, the verifier, and the nonce.
 */
export interface TenantConsentPort {
  /** Entra's admin consent page, which sends the browser back with the tenant it was granted in. */
  consentUrl(input: { state: string; redirectUri: string }): string;
  /** Sign-in to that tenant alone, by the authorization code flow with PKCE and a nonce. */
  signInUrl(input: {
    tenant: string;
    state: string;
    challenge: string;
    nonce: string;
    redirectUri: string;
  }): string;
  /**
   * The sign-in's code redeemed: the tenant its ID token names, which must be `tenant`, with the
   * nonce sealed, and the account that signed in; refused `not_consented` when the app has no
   * token of its own there, so no consent was given, and `invalid_input` for a code or token that
   * does not hold.
   */
  confirm(input: {
    tenant: string;
    code: string;
    verifier: string;
    nonce: string;
    redirectUri: string;
  }): Promise<{ tenantId: string; subject: string; account: string }>;
}
