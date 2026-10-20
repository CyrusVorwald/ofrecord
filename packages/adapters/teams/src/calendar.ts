import {
  authorizationUrl,
  boundedFetch,
  type CalendarEvent,
  type CalendarPort,
  calendarRefusal,
  isJsonObject,
  jsonAt,
  textOf,
} from "@ofrecord/ports";
import { type MicrosoftSignInOptions, microsoftSignIn } from "./signin.ts";

/**
 * A person's Outlook calendar through Microsoft Graph, read only (ADR 0018, section 9), on the same
 * app registration as Teams transcripts: the authorization code flow with PKCE against the cloud's
 * sign-in host for any work account (`organizations`), delegated `Calendars.Read` and nothing that
 * writes, and `calendarView` between two instants in UTC.
 */
export type MicrosoftCalendarOptions = MicrosoftSignInOptions;

const SCOPES = ["openid", "email", "offline_access", "Calendars.Read"] as const;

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
  const { cloud } = options;
  const { refresh, ...signIn } = microsoftSignIn(options, SCOPES);
  return {
    ...signIn,

    async events({ refreshToken, from, to }) {
      const granted = await refresh(refreshToken);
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
              authorization: `Bearer ${granted.accessToken}`,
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
      return { events, refreshToken: granted.refreshToken };
    },
  };
}
