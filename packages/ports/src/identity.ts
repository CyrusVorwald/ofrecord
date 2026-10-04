/**
 * Identity for Members: OpenID Connect only (ADR 0006). The adapter runs the authorization code
 * flow with PKCE; the service keeps `state`, `nonce`, and `codeVerifier` in a short-lived cookie
 * between the two calls and resolves the Member by `(issuer, subject)`.
 */
export interface IdentityClaims {
  /** The validated `iss`, stored in `members.idp_issuer`. */
  issuer: string;
  /** The validated `sub`, stored in `members.idp_subject`. */
  subject: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  /** The raw ID token, kept for `id_token_hint` at sign-out; never read for claims. */
  idToken?: string;
}

export interface SignInStart {
  /** Where to send the browser. */
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface IdentityPort {
  /** `login` asks the provider for credentials again (OpenID Connect Core 1.0, 3.1.2.1). */
  beginSignIn(input: {
    redirectUri: string;
    loginHint?: string;
    prompt?: "login";
  }): Promise<SignInStart>;
  /**
   * Validates the callback against the values from `beginSignIn`, exchanges the code, validates the
   * ID token, and returns its claims. Refuses with `state_mismatch`, `nonce_mismatch`,
   * `invalid_token`, `provider_error`, or `discovery_failed`.
   */
  completeSignIn(input: {
    redirectUri: string;
    callbackUrl: URL;
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<IdentityClaims>;
  /** The provider's sign-out page, or null when it offers none. */
  signOutUrl(input: { postSignOutRedirectUri: string }): Promise<string | null>;
}
