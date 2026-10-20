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
 * boundary) answers 404. A calendar provider sends the person's browser back to `/calendar/connected`,
 * and a context app's provider (a person's Outlook mail) to `/accounts/connected`, with a code and the
 * state OfRecord sealed, under their own session cookie.
 */
const TEAMS_NOTIFICATIONS_PATHS = [
  "/platforms/teams/notifications/:organization",
  "/platforms/teams/lifecycle/:organization",
] as const;
const CALENDAR_RETURN_PATH = "/calendar/connected";
const ACCOUNT_RETURN_PATH = "/accounts/connected";
const ACCOUNT_SETTINGS = "/settings/accounts";
const TENANT_CONSENTED_PATH = "/microsoft/consented";
const TENANT_SIGNED_IN_PATH = "/microsoft/signed-in";
const ORGANIZATION_SETTINGS = "/settings/organization";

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

  /**
   * A provider's return to the person who began connecting: under their own session, the code
   * and state handed to `finish`, and back to the settings page that began it, saying how it went.
   */
  const providerReturn = (
    path: string,
    settings: string,
    param: string,
    finish: (
      caller: NonNullable<Awaited<ReturnType<typeof callerFrom>>>,
      input: { code: string; state: string },
    ) => Promise<unknown>,
  ) =>
    app.get(path, async (c) => {
      const caller = await callerFrom(c, deps);
      const code = c.req.query("code");
      const state = c.req.query("state");
      if (!caller)
        return c.redirect(`/auth/sign-in?return_to=${encodeURIComponent(settings)}`, 302);
      // The provider sends an `error` instead of a code when the person cancelled.
      if (!code || !state) return c.redirect(settings, 302);
      try {
        await finish(caller, { code, state });
        return c.redirect(`${settings}?${param}=connected`, 302);
      } catch (error) {
        if (!isServiceError(error) || error.status >= 500) throw error;
        return c.redirect(`${settings}?${param}=expired`, 302);
      }
    });
  providerReturn(CALENDAR_RETURN_PATH, CALENDAR_SETTINGS, "calendar", (caller, input) =>
    deps.service.calendar.finish(caller, input),
  );
  // A person's own mailbox for context (wave 6, slice K2).
  providerReturn(ACCOUNT_RETURN_PATH, ACCOUNT_SETTINGS, "account", (caller, input) =>
    deps.service.contextAccounts.finish(caller, input),
  );

  // The Organization's Microsoft tenant (static review SB-1): Entra's admin consent page returns
  // the tenant it was granted in, and the administrator then signs in to it, which proves it.
  app.get(TENANT_CONSENTED_PATH, async (c) => {
    const caller = await callerFrom(c, deps);
    if (!caller)
      return c.redirect(
        `/auth/sign-in?return_to=${encodeURIComponent(ORGANIZATION_SETTINGS)}`,
        302,
      );
    const state = c.req.query("state");
    const tenant = c.req.query("tenant");
    // Entra sends `error` instead when the administrator declined.
    if (!state || !tenant || c.req.query("admin_consent") !== "True")
      return c.redirect(`${ORGANIZATION_SETTINGS}?tenant=declined`, 302);
    try {
      return c.redirect(
        await deps.service.microsoftTenant.consented(caller, { state, tenant, adminConsent: true }),
        302,
      );
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      return c.redirect(`${ORGANIZATION_SETTINGS}?tenant=expired`, 302);
    }
  });
  app.get(TENANT_SIGNED_IN_PATH, async (c) => {
    const caller = await callerFrom(c, deps);
    if (!caller)
      return c.redirect(
        `/auth/sign-in?return_to=${encodeURIComponent(ORGANIZATION_SETTINGS)}`,
        302,
      );
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) return c.redirect(`${ORGANIZATION_SETTINGS}?tenant=declined`, 302);
    try {
      await deps.service.microsoftTenant.finish(caller, { code, state });
      return c.redirect(`${ORGANIZATION_SETTINGS}?tenant=connected`, 302);
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
      const taken = isServiceError(error, "refused");
      return c.redirect(`${ORGANIZATION_SETTINGS}?tenant=${taken ? "taken" : "expired"}`, 302);
    }
  });
}
