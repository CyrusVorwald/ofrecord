import { isServiceError, type Service } from "@ofrecord/service";
import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { callerFrom } from "./caller.ts";

/**
 * Meeting platforms' and calendars' own paths (wave 6, slice C; docs/api-surface.md, Workspace and
 * meetings). Microsoft Graph posts "transcript available" and lifecycle notifications for an
 * Organization's Teams meetings to `/platforms/teams/{notifications,lifecycle}/<organization>`:
 * the adapter reads them, the service checks each one's secret and only then asks Graph itself, so
 * a forged post changes nothing. Graph validates the address by posting a `validationToken`, which
 * is echoed as plain text within its ten seconds. A deployment that takes no notifications (a
 * boundary) answers 404. A calendar provider sends the person's browser back to `/calendar/connected`
 * with a code and the state OfRecord sealed, under their own session cookie.
 */
const TEAMS_NOTIFICATIONS_PATHS = [
  "/platforms/teams/notifications/:organization",
  "/platforms/teams/lifecycle/:organization",
] as const;
const CALENDAR_RETURN_PATH = "/calendar/connected";

/** A notification post holds a batch of small JSON objects; Graph batches at most a few hundred. */
const NOTIFICATION_LIMIT = 1024 * 1024;
const CALENDAR_SETTINGS = "/settings/calendar";

export function bindMeetingPlatforms(app: Hono<Env>, deps: { service: Service }): void {
  for (const path of TEAMS_NOTIFICATIONS_PATHS)
    app.post(
      path,
      bodyLimit({ maxSize: NOTIFICATION_LIMIT, onError: (c) => c.body(null, 413) }),
      async (c) => {
        const answer = await deps.service.meetingPlatforms.teamsNotification(
          c.req.param("organization") ?? "",
          c.req.raw,
        );
        if (answer.status === 200)
          return c.body(answer.body, 200, { "content-type": "text/plain; charset=utf-8" });
        return c.body(null, answer.status as 202 | 400 | 404);
      },
    );

  app.get(CALENDAR_RETURN_PATH, async (c) => {
    const caller = await callerFrom(c, deps);
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!caller)
      return c.redirect(`/auth/sign-in?return_to=${encodeURIComponent(CALENDAR_SETTINGS)}`, 302);
    // The provider sends an `error` instead of a code when the person cancelled.
    if (!code || !state) return c.redirect(CALENDAR_SETTINGS, 302);
    try {
      await deps.service.calendar.finish(caller, { code, state });
      return c.redirect(`${CALENDAR_SETTINGS}?calendar=connected`, 302);
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      return c.redirect(`${CALENDAR_SETTINGS}?calendar=expired`, 302);
    }
  });
}
