import {
  authorizationUrl,
  byCodeUnit,
  type CalendarEvent,
  type CalendarPort,
  calendarRefusal,
  jsonAt,
  textOf,
  vendorClient,
  vendorShape,
} from "@ofrecord/ports";
import { z } from "zod";
import { graphInstant, listOf, pages } from "./graph.ts";
import { type MicrosoftSignInOptions, microsoftSignIn } from "./signin.ts";

/**
 * A person's Outlook calendar through Microsoft Graph, read only (ADR 0018, section 9), on the same
 * app registration as Teams transcripts: the authorization code flow with PKCE against the cloud's
 * sign-in host for any work account (`organizations`), delegated `Calendars.Read` and nothing that
 * writes, and `calendarView` between two instants in UTC.
 */
export type MicrosoftCalendarOptions = MicrosoftSignInOptions;

const SCOPES = ["openid", "email", "offline_access", "Calendars.Read"] as const;
/** A calendar's view is read to 10 pages of 100, far past what 14 days hold. */
const CALENDAR_PAGES = 10;

const graph = vendorClient({
  who: "Microsoft Graph API",
  timeoutMs: 10_000,
  refusal: calendarRefusal,
});

/** What the adapter relies on in an event: its id. */
const Event = z.looseObject({ id: z.string().min(1) });

/** An event, or none when Graph names no start or end it can read: such an event has no place on a calendar. */
function eventOf(e: Record<string, unknown>): CalendarEvent[] {
  const startsAt = graphInstant(e.start)?.toISOString();
  const endsAt = graphInstant(e.end)?.toISOString();
  if (!startsAt || !endsAt) return [];
  return [
    {
      id: vendorShape(Event, e, "Microsoft Graph API").id,
      title: textOf(e.subject) ?? "",
      startsAt,
      endsAt,
      allDay: e.isAllDay === true,
      joinUrl: textOf(jsonAt(e, "onlineMeeting", "joinUrl")) ?? null,
      attendees: listOf(e.attendees).flatMap((a) => {
        const email = textOf(jsonAt(a, "emailAddress", "address"));
        return email ? [{ name: textOf(jsonAt(a, "emailAddress", "name")) ?? null, email }] : [];
      }),
    },
  ];
}

export function microsoftCalendar(options: MicrosoftCalendarOptions): CalendarPort {
  const { cloud } = options;
  const { refresh, ...signIn } = microsoftSignIn(options, SCOPES);
  return {
    ...signIn,

    async events({ grant, from, to }) {
      const granted = await refresh(grant.refreshToken);
      if (granted.refreshToken !== grant.refreshToken) grant.rotated?.(granted.refreshToken);
      const view = authorizationUrl(`${cloud.graph}/v1.0/me/calendarView`, {
        startDateTime: from.toISOString(),
        endDateTime: to.toISOString(),
        $select: "id,subject,start,end,isAllDay,onlineMeeting,attendees",
        $orderby: "start/dateTime",
        $top: "100",
      });
      const headers = {
        authorization: `Bearer ${granted.accessToken}`,
        prefer: 'outlook.timezone="UTC"',
      };
      const listed = await pages(
        async (link) => (await graph.ok(link, { headers })).json(),
        `${cloud.graph}/v1.0/`,
        view,
        CALENDAR_PAGES,
      );
      return listed.flatMap(eventOf).sort((a, b) => byCodeUnit(a.startsAt, b.startsAt));
    },
  };
}
