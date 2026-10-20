import {
  authorizationUrl,
  boundedFetch,
  type CalendarEvent,
  type CalendarPort,
  calendarRefusal,
  idTokenClaims,
  isJsonObject,
  jsonAt,
  PortError,
  textOf,
  tokenGrant,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";

/**
 * A person's Outlook calendar through Microsoft Graph, read only (ADR 0018, section 9), on the same
 * app registration as Teams transcripts: the authorization code flow with PKCE against the cloud's
 * sign-in host for any work account (`organizations`), delegated `Calendars.Read` and nothing that
 * writes, and `calendarView` between two instants in UTC.
 */
export interface MicrosoftCalendarOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
}

const SCOPES = ["openid", "email", "offline_access", "Calendars.Read"] as const;
const SIGN_IN = "Microsoft sign-in service";

/** A Graph instant in UTC, as `Prefer: outlook.timezone="UTC"` answers it, to ISO 8601. */
const utc = (v: unknown) => {
  const at = textOf(jsonAt(v, "dateTime"));
  return at ? new Date(at.endsWith("Z") ? at : `${at}Z`).toISOString() : "";
};

const listOf = (v: unknown) => (Array.isArray(v) ? v.filter(isJsonObject) : []);

function eventOf(e: Record<string, unknown>): CalendarEvent {
  return {
    id: String(e.id),
    title: textOf(e.subject) ?? "",
    startsAt: utc(e.start),
    endsAt: utc(e.end),
    joinUrl: textOf(jsonAt(e, "onlineMeeting", "joinUrl")) ?? null,
    attendees: listOf(e.attendees).flatMap((a) => {
      const email = textOf(jsonAt(a, "emailAddress", "address"));
      return email ? [{ name: textOf(jsonAt(a, "emailAddress", "name")) ?? null, email }] : [];
    }),
  };
}

export function microsoftCalendar(options: MicrosoftCalendarOptions): CalendarPort {
  const { cloud, appId, appSecret } = options;
  const authority = `${cloud.loginEndpoint}/organizations/oauth2/v2.0`;
  const scope = SCOPES.join(" ");
  const client = { client_id: appId, client_secret: appSecret, scope };

  return {
    provider: "microsoft",
    scopes: SCOPES,

    authorizeUrl: ({ state, challenge, redirectUri, loginHint }) =>
      authorizationUrl(`${authority}/authorize`, {
        client_id: appId,
        response_type: "code",
        redirect_uri: redirectUri,
        response_mode: "query",
        scope,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        login_hint: loginHint,
      }),

    async exchange({ code, verifier, redirectUri }) {
      const answered = await tokenGrant(
        `${authority}/token`,
        {
          ...client,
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
      return { account, refreshToken, scopes: String(answered.scope ?? scope).split(" ") };
    },

    async events({ refreshToken, from, to }) {
      const answered = await tokenGrant(
        `${authority}/token`,
        { ...client, grant_type: "refresh_token", refresh_token: refreshToken },
        SIGN_IN,
        "refresh",
      );
      const view = authorizationUrl(`${cloud.graph}/v1.0/me/calendarView`, {
        startDateTime: from.toISOString(),
        endDateTime: to.toISOString(),
        $select: "id,subject,start,end,onlineMeeting,attendees",
        $orderby: "start/dateTime",
        $top: "100",
      });
      const read: unknown = JSON.parse(
        await boundedFetch(
          view,
          {
            headers: {
              authorization: `Bearer ${String(answered.access_token)}`,
              prefer: 'outlook.timezone="UTC"',
            },
          },
          {
            who: "Microsoft Graph",
            timeoutMs: 10_000,
            refusal: calendarRefusal("Microsoft Graph"),
          },
        ),
      );
      const events = listOf(jsonAt(read, "value"))
        .map(eventOf)
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return { events, refreshToken: textOf(answered.refresh_token) ?? refreshToken };
    },
  };
}
