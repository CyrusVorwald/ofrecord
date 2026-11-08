import type { DelegatedSignIn, RefreshGrant } from "./delegated.ts";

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
  /**
   * Events from `from` to `to`, by start, leaving out one whose start or end the provider does not
   * name as an instant or a day; the grant is told the refresh token the provider rotated to.
   */
  events(input: { grant: RefreshGrant; from: Date; to: Date }): Promise<CalendarEvent[]>;
}

export interface CalendarEvent {
  id: string;
  title: string;
  /** An all-day event's first day at midnight UTC, with `allDay`; a timed one's instant. */
  startsAt: string;
  endsAt: string;
  /** The event takes whole days, so its start and end name days, not instants in any zone. */
  allDay: boolean;
  /** The online meeting's join link, when the event has one. */
  joinUrl: string | null;
  attendees: { name: string | null; email: string }[];
}

/** The days ahead a Case offers events from. */
export const CALENDAR_DAYS_AHEAD = 14;
