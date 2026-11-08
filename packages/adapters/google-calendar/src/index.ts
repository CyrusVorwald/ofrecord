import {
  accessTokenOf,
  authorizationUrl,
  byCodeUnit,
  type CalendarEvent,
  type CalendarPort,
  calendarRefusal,
  type DelegatedGrant,
  type HeldToken,
  heldToken,
  idTokenClaims,
  isJsonObject,
  jsonAt,
  PortError,
  type RefreshGrant,
  textOf,
  tokenGrant,
  vendorClient,
  vendorShape,
} from "@ofrecord/ports";
import { z } from "zod";
import type { GoogleHosts } from "./hosts.ts";

/**
 * A person's Google calendar, read only (ADR 0018, section 9): Google's OAuth 2.0 for web server
 * apps with PKCE and offline access, the `calendar.events.readonly` scope and nothing that writes,
 * and the primary calendar's events between two instants, recurring ones expanded. A Google Meet
 * event's join link is its `hangoutLink`; a Teams meeting a Google calendar holds carries its link
 * in the location or description, which is read so it can be linked to its Teams transcript.
 */
export interface GoogleCalendarOptions {
  clientId: string;
  clientSecret: string;
  /** Google's hosts; a fake's in development and tests. */
  hosts?: GoogleHosts;
}

const GOOGLE_HOSTS: GoogleHosts = {
  accounts: "https://accounts.google.com",
  oauth: "https://oauth2.googleapis.com",
  calendar: "https://www.googleapis.com",
};

const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.events.readonly",
] as const;

const SIGN_IN = "Google sign-in service";
const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";
/** An events list is read to 10 pages of 100, far past what 14 days hold. */
const EVENT_PAGES = 10;
/** The refresh tokens whose access tokens are held at once; past this, the map starts over. */
const HELD_GRANTS = 500;
type Json = Record<string, unknown>;
const listOf = (v: unknown) => (Array.isArray(v) ? v.filter(isJsonObject) : []);
const text = (v: unknown): string | null => textOf(v) ?? null;
const clock = { now: () => new Date() };

/** What the adapter relies on in an event: its id. */
const Event = z.looseObject({ id: z.string().min(1) });

const TEAMS_LINK =
  /https:\/\/(?:teams\.microsoft\.com|teams\.cloud\.microsoft|gov\.teams\.microsoft\.us|dod\.teams\.microsoft\.us)\/l\/meetup-join\/[^\s"<>]+/;

/** An event's join link: Meet's own, a video entry point, or a Teams link in its text. */
function joinUrlOf(e: Json): string | null {
  const video = listOf(jsonAt(e, "conferenceData", "entryPoints")).find(
    (p) => p.entryPointType === "video",
  );
  const inText = TEAMS_LINK.exec(`${text(e.location) ?? ""} ${text(e.description) ?? ""}`)?.[0];
  return inText ?? text(e.hangoutLink) ?? text(video?.uri) ?? null;
}

/** An all-day event's date as midnight UTC; a timed one's instant; null when it names neither. */
const instant = (v: unknown) => {
  const at = new Date(text(jsonAt(v, "dateTime")) ?? text(jsonAt(v, "date")) ?? NaN);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
};

/** An event, or none when Google names no start or end it can read: such an event has no place on a calendar. */
function eventOf(e: Json): CalendarEvent[] {
  const startsAt = instant(e.start);
  const endsAt = instant(e.end);
  if (!startsAt || !endsAt) return [];
  const attendees = listOf(e.attendees);
  return [
    {
      id: vendorShape(Event, e, "Google Calendar API").id,
      title: text(e.summary) ?? "",
      startsAt,
      endsAt,
      // Google names an all-day event by `date` alone, never a `dateTime`.
      allDay: !text(jsonAt(e.start, "dateTime")) && Boolean(text(jsonAt(e.start, "date"))),
      joinUrl: joinUrlOf(e),
      attendees: attendees
        .filter((a) => text(a.email))
        .map((a) => ({ name: text(a.displayName), email: String(a.email) })),
    },
  ];
}

export function googleCalendar(options: GoogleCalendarOptions): CalendarPort {
  const hosts = options.hosts ?? GOOGLE_HOSTS;
  const client = { client_id: options.clientId, client_secret: options.clientSecret };
  const token = (fields: Record<string, string>, grant: "code" | "refresh") =>
    tokenGrant(`${hosts.oauth}/token`, { ...client, ...fields }, SIGN_IN, grant);
  const signIn = vendorClient({ who: SIGN_IN, timeoutMs: 10_000 });
  const calendar = vendorClient({
    who: "Google Calendar API",
    timeoutMs: 10_000,
    refusal: calendarRefusal,
  });
  /**
   * The access token per refresh token, held for its `expires_in` (`heldToken`), so a read does
   * not first ask Google for a token. Google answers a new refresh token only rarely; when it does,
   * the grant whose read renewed is told.
   */
  const held = new Map<string, { grant: RefreshGrant; token: HeldToken<string> }>();
  const tokenFor = (grant: RefreshGrant) => {
    let entry = held.get(grant.refreshToken);
    if (!entry) {
      if (held.size > HELD_GRANTS) held.clear();
      const asked = grant.refreshToken;
      const made: { grant: RefreshGrant; token: HeldToken<string> } = {
        grant,
        token: heldToken(
          async () => {
            const answered = await token(
              { grant_type: "refresh_token", refresh_token: asked },
              "refresh",
            );
            const rotated = text(answered.refresh_token);
            if (rotated && rotated !== asked) made.grant.rotated?.(rotated);
            return accessTokenOf(answered, SIGN_IN, Date.now());
          },
          { advisoryMs: 60_000, mandatoryMs: 60_000, clock },
        ),
      };
      entry = made;
      held.set(asked, entry);
    }
    entry.grant = grant;
    return entry.token;
  };
  /**
   * One read with the grant's access token, read once more with a new one after a 401 Google
   * answered, since the held one may have been revoked before its end.
   */
  const withAccess = async (grant: RefreshGrant, url: string) => {
    const token = tokenFor(grant);
    const read = async () =>
      (
        await calendar.ok(url, { headers: { authorization: `Bearer ${await token.get()}` } })
      ).json();
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof PortError && error.status === 401)) throw error;
      token.drop();
      return read();
    }
  };

  return {
    provider: "google",
    scopes: SCOPES,

    authorizeUrl: ({ state, challenge, redirectUri, loginHint }) =>
      authorizationUrl(`${hosts.accounts}/o/oauth2/v2/auth`, {
        client_id: options.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: "false",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        login_hint: loginHint,
      }),

    async exchange({ code, verifier, redirectUri }): Promise<DelegatedGrant> {
      const answered = await token(
        {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
        "code",
      );
      const claims = idTokenClaims(answered.id_token);
      const account = text(claims.email);
      const subject = text(claims.sub);
      const refreshToken = text(answered.refresh_token);
      if (!(account && refreshToken))
        throw new PortError("provider_error", "Google's sign-in service answered no account.");
      const scopes = String(answered.scope ?? "").split(" ");
      // A person or an administrator can grant less than was asked; without the calendar there is
      // nothing to read, so the connection is refused rather than shown as connected.
      if (!scopes.includes(CALENDAR_SCOPE))
        throw new PortError("invalid_input", "Google did not let OfRecord read the calendar.");
      return { account, refreshToken, scopes, ...(subject ? { subject } : {}) };
    },

    // Google's revocation endpoint ends the grant and every token from it (RFC 7009).
    async revoke(refreshToken) {
      held.delete(refreshToken);
      await signIn.ok(`${hosts.oauth}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken }),
      });
    },

    async events({ grant, from, to }) {
      const items: Json[] = [];
      let pageToken: string | null = null;
      // Every page of the list, following `nextPageToken` to a cap.
      for (let page = 0; page < EVENT_PAGES; page += 1) {
        const url = authorizationUrl(`${hosts.calendar}/calendar/v3/calendars/primary/events`, {
          timeMin: from.toISOString(),
          timeMax: to.toISOString(),
          singleEvents: "true",
          orderBy: "startTime",
          maxResults: "100",
          ...(pageToken ? { pageToken } : {}),
        });
        const read = await withAccess(grant, url);
        items.push(...listOf(read.items));
        pageToken = text(read.nextPageToken);
        if (!pageToken) break;
      }
      return items
        .filter((e) => e.status !== "cancelled")
        .flatMap(eventOf)
        .sort((a, b) => byCodeUnit(a.startsAt, b.startsAt));
    },
  };
}

export { FAKE_GOOGLE_PATH, fakeGoogle } from "./fake.ts";
