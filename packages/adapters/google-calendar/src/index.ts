import {
  authorizationUrl,
  boundedFetch,
  type CalendarEvent,
  type CalendarGrant,
  type CalendarPort,
  calendarRefusal,
  idTokenClaims,
  isJsonObject,
  jsonAt,
  PortError,
  textOf,
  tokenGrant,
} from "@ofrecord/ports";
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
type Json = Record<string, unknown>;
const listOf = (v: unknown) => (Array.isArray(v) ? v.filter(isJsonObject) : []);
const text = (v: unknown): string | null => textOf(v) ?? null;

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

/** An all-day event's date as midnight UTC; a timed one's instant. */
const instant = (v: unknown) => {
  const at = text(jsonAt(v, "dateTime")) ?? text(jsonAt(v, "date"));
  return at ? new Date(at).toISOString() : "";
};

function eventOf(e: Json): CalendarEvent {
  const attendees = listOf(e.attendees);
  return {
    id: String(e.id),
    title: text(e.summary) ?? "",
    startsAt: instant(e.start),
    endsAt: instant(e.end),
    joinUrl: joinUrlOf(e),
    attendees: attendees
      .filter((a) => text(a.email))
      .map((a) => ({ name: text(a.displayName), email: String(a.email) })),
  };
}

export function googleCalendar(options: GoogleCalendarOptions): CalendarPort {
  const hosts = options.hosts ?? GOOGLE_HOSTS;
  const client = { client_id: options.clientId, client_secret: options.clientSecret };
  const token = (fields: Record<string, string>, grant: "code" | "refresh") =>
    tokenGrant(`${hosts.oauth}/token`, { ...client, ...fields }, SIGN_IN, grant);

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

    async exchange({ code, verifier, redirectUri }): Promise<CalendarGrant> {
      const answered = await token(
        {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
        },
        "code",
      );
      const account = text(idTokenClaims(answered.id_token).email);
      const refreshToken = text(answered.refresh_token);
      if (!(account && refreshToken))
        throw new PortError("provider_error", "Google's sign-in service answered no account.");
      return { account, refreshToken, scopes: String(answered.scope ?? "").split(" ") };
    },

    // Google's revocation endpoint ends the grant and every token from it (RFC 7009).
    async revoke(refreshToken) {
      await boundedFetch(
        `${hosts.oauth}/revoke`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken }),
        },
        { who: SIGN_IN, timeoutMs: 10_000 },
      );
    },

    async events({ refreshToken, from, to }) {
      const answered = await token(
        { grant_type: "refresh_token", refresh_token: refreshToken },
        "refresh",
      );
      const url = authorizationUrl(`${hosts.calendar}/calendar/v3/calendars/primary/events`, {
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "100",
      });
      const read: unknown = JSON.parse(
        await boundedFetch(
          url,
          { headers: { authorization: `Bearer ${String(answered.access_token)}` } },
          {
            who: "Google Calendar",
            timeoutMs: 10_000,
            refusal: calendarRefusal("Google Calendar"),
          },
        ),
      );
      const events = listOf(jsonAt(read, "items"))
        .filter((e) => e.status !== "cancelled")
        .map(eventOf)
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return { events, refreshToken: text(answered.refresh_token) ?? refreshToken };
    },
  };
}

export { FAKE_GOOGLE_PATH, fakeGoogle } from "./fake.ts";
