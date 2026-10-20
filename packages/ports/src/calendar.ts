/**
 * A person's own calendar, read only and by their choice (ADR 0018, section 9), so a Case can offer
 * the meeting coming up about it and link it with no extra step. The port signs the person in to
 * the provider with the authorization code flow and PKCE, keeps nothing but the refresh token the
 * caller seals, and reads events between two instants live, never stored.
 *
 * Refusals: `access_revoked` when the grant no longer works (revoked, expired, or the tenant's
 * consent withdrawn), `invalid_input` for a code or state the provider refuses, `rate_limited`,
 * `timeout`, and `provider_error`.
 */
export interface CalendarPort extends DelegatedSignIn {
  /** Events from `from` to `to`, by start; the refresh token the provider rotated to, when it did. */
  events(input: {
    refreshToken: string;
    from: Date;
    to: Date;
  }): Promise<{ events: CalendarEvent[]; refreshToken: string }>;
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
  }): Promise<CalendarGrant>;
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

export interface CalendarGrant {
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

export interface CalendarEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  /** The online meeting's join link, when the event has one. */
  joinUrl: string | null;
  attendees: { name: string | null; email: string }[];
}

/** The days ahead a Case offers events from. */
export const CALENDAR_DAYS_AHEAD = 14;
