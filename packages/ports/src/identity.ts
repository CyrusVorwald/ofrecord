/**
 * Identity for Members: OpenID Connect only (ADR 0006). The adapter runs the authorization code
 * flow with PKCE; the API keeps `state`, `nonce`, and `codeVerifier` in a short-lived cookie
 * between the two calls, and the service resolves the Member by `(issuer, subject)`.
 */
export interface IdentityClaims {
  /** The validated `iss`, stored in `members.idp_issuer`. */
  issuer: string;
  /** The validated `sub`, stored in `members.idp_subject`. */
  subject: string;
  email?: string;
  emailVerified?: boolean;
  /**
   * The person's name as the provider holds it (`name`, else `given_name` and `family_name`),
   * which a sign-up offers as the new administrator's own (wave 7, OWN-2).
   */
  name?: string;
  /** The raw ID token, kept for `signOutUrl`'s `idTokenHint`; never read for claims. */
  idToken?: string;
  /**
   * When Microsoft Entra issued the token: the tenant (`tid`) and the person's object id there
   * (`oid`), which match the same person in Teams (ADR 0014, Who is signed in).
   */
  entra?: { tenantId: string; objectId: string };
  /**
   * How the person signed in, when the provider said: the `amr` methods (RFC 8176), the `acr`
   * class, and `auth_time`. What a Decision records of its sign-in (docs/security.md,
   * Identification at decision).
   */
  authMethods?: string[];
  authContextClass?: string;
  authTime?: Date;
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
   * `invalid_token`, `provider_error` (a refusal), or `unavailable` (the provider could not be
   * reached or was not answering, at discovery, the token endpoint or its keys).
   */
  completeSignIn(input: {
    redirectUri: string;
    callbackUrl: URL;
    state: string;
    nonce: string;
    codeVerifier: string;
  }): Promise<IdentityClaims>;
  /**
   * The provider's whole end-session request, or null when it offers none: its sign-out page with
   * the address to return to, and the ID token the session kept as `id_token_hint` when given
   * (OpenID Connect RP-Initiated Logout 1.0, section 2).
   */
  signOutUrl(input: {
    postSignOutRedirectUri: string;
    idTokenHint?: string;
  }): Promise<string | null>;
}
