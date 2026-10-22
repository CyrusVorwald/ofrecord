/**
 * A grant in use: the refresh token the caller unsealed, and `rotated`, told the refresh token the
 * provider answered in its place, so the caller keeps the newest and the next read of the same
 * request uses it. One mechanism for every delegated read, the calendar's and the context
 * connectors'.
 */
export interface RefreshGrant {
  refreshToken: string;
  rotated?(refreshToken: string): void;
}

/**
 * A person's own read-only grant at a provider, by the authorization code flow with PKCE (RFC 6749,
 * RFC 7636): their calendar (ADR 0018, section 9) or their mailbox for context (ADR 0014,
 * section 7). The caller seals the refresh token and keeps nothing else.
 */
export interface DelegatedSignIn {
  /** `microsoft` or `google`, the value of `account_connections.provider`. */
  provider: string;
  /** The read-only scopes it asks for. */
  scopes: readonly string[];
  /** Where the person's browser goes to grant the read. */
  authorizeUrl(input: {
    state: string;
    challenge: string;
    redirectUri: string;
    /** The person's own address, so the provider offers their account first. */
    loginHint?: string;
    /** The Organization's own tenant, where the provider has them, so no other signs in. */
    tenant?: string;
    /** The scopes asked this time, where fewer than `scopes` (`scopesFor`); all of them else. */
    scopes?: readonly string[];
  }): string;
  /** The grant the provider answered the browser's return with, for the scopes asked. */
  exchange(input: {
    code: string;
    verifier: string;
    redirectUri: string;
    scopes?: readonly string[];
  }): Promise<DelegatedGrant>;
  /**
   * Where one grant serves several apps (static review N-scopes), the scopes a set of them needs,
   * each asked only when the person first connects that app, as Entra's incremental consent asks.
   */
  scopesFor?(apps: readonly string[]): string[];
  /** The apps a grant's scopes serve. */
  appsGranted?(scopes: readonly string[]): string[];
  /**
   * Ends the grant at the provider, where it has a way to (Google's revocation endpoint, RFC 7009);
   * absent where it has none for one grant (Entra), and the grant is then only forgotten.
   */
  revoke?(refreshToken: string): Promise<void>;
}

/** What the provider granted: the account, its refresh token, and the scopes it holds. */
export interface DelegatedGrant {
  /** The account's address, as the provider names it. */
  account: string;
  refreshToken: string;
  scopes: string[];
  /**
   * The account's own id, which never changes, where the provider signs one: Entra's object id
   * (`oid`). An address may change hands; this does not.
   */
  subject?: string;
  /** The tenant the account belongs to, where the provider has them: Entra's `tid`. */
  tenantId?: string;
}
