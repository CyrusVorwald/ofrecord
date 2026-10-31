import {
  calendarReturnPath,
  contextAccountReturnPath,
  microsoftTenantPaths,
  type Service,
} from "@ofrecord/service";
import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  codeAndState,
  ORGANIZATION_SETTINGS,
  type ProviderReturn,
  providerReturn,
} from "./provider-return.ts";

/**
 * Meeting platforms' and calendars' own paths (wave 6, slice C; docs/api-surface.md, Workspace and
 * meetings). Microsoft Graph posts "transcript available" and its lifecycle notifications for an
 * Organization's Teams meetings to `/platforms/teams/notifications/<organization>`: the adapter
 * reads them, the service checks each one's secret and only then asks Graph itself, so a forged
 * post changes nothing. Graph validates the address with a challenge, which the adapter answers as
 * Graph asks (the token echoed as plain text within its ten seconds), and the route sends that
 * answer as it is. A deployment that takes no notifications (a boundary) answers 404. A calendar provider sends the person's browser back to `/calendar/connected`,
 * and a context app's provider (a person's Outlook mail) to `/accounts/connected`, with a code and the
 * state OfRecord sealed, under their own session cookie.
 */
const TEAMS_NOTIFICATIONS_PATH = "/platforms/teams/notifications/:organization";
const ACCOUNT_SETTINGS = "/settings/accounts";

/** A notification post holds a batch of small JSON objects; Graph batches at most a few hundred. */
const NOTIFICATION_LIMIT = 1024 * 1024;
const CALENDAR_SETTINGS = "/settings/calendar";

export function bindMeetingPlatforms(
  app: Hono<Env>,
  deps: { service: Service; publicUrl: string },
): void {
  app.post(
    TEAMS_NOTIFICATIONS_PATH,
    bodyLimit({ maxSize: NOTIFICATION_LIMIT, onError: (c) => c.body(null, 413) }),
    (c) =>
      deps.service.meetingPlatforms.teamsNotification(c.req.param("organization") ?? "", c.req.raw),
  );

  /**
   * A person's own connection's return to its settings page: `?<param>=connected`, or `expired`
   * when refused or when a return without a session dropped the code; a cancel at the provider
   * changes nothing and says nothing.
   */
  const settingsReturn = (
    path: string,
    settings: string,
    param: string,
    finish: ProviderReturn<{ code: string; state: string }, unknown>["finish"],
  ) =>
    providerReturn(app, deps, path, {
      page: () => settings,
      read: codeAndState,
      finish,
      done: (page) => `${page}?${param}=connected`,
      cancelled: (page) => page,
      unfinished: (page) => `${page}?${param}=expired`,
      refused: (c, page) => c.redirect(`${page}?${param}=expired`, 302),
    });
  settingsReturn(calendarReturnPath, CALENDAR_SETTINGS, "calendar", (caller, input) =>
    deps.service.calendar.finish(caller, input),
  );
  // A person's own mailbox for context (wave 6, slice K2).
  settingsReturn(contextAccountReturnPath, ACCOUNT_SETTINGS, "account", (caller, input) =>
    deps.service.contextAccounts.finish(caller, input),
  );

  // The Organization's Microsoft tenant (static review SB-1): Entra's admin consent page returns
  // the tenant it was granted in, and the administrator then signs in to it, which proves it.
  // Entra sends `error` instead of what it granted when the administrator declined.
  const declined = (page: string) => `${page}?tenant=declined`;
  // A return without a session drops what Entra sent, so the trip must begin again.
  const expired = (page: string) => `${page}?tenant=expired`;
  providerReturn(app, deps, microsoftTenantPaths.consented, {
    page: () => ORGANIZATION_SETTINGS,
    read: (c) => {
      const state = c.req.query("state");
      const tenant = c.req.query("tenant");
      return state && tenant && c.req.query("admin_consent") === "True"
        ? { state, tenant, adminConsent: true }
        : undefined;
    },
    finish: (caller, input) => deps.service.microsoftTenant.consented(caller, input),
    // On to the tenant's own sign-in, which proves it.
    done: (_page, signIn) => signIn,
    cancelled: declined,
    unfinished: expired,
    refused: (c, page) => c.redirect(expired(page), 302),
  });
  providerReturn(app, deps, microsoftTenantPaths.signedIn, {
    page: () => ORGANIZATION_SETTINGS,
    read: codeAndState,
    finish: (caller, input) => deps.service.microsoftTenant.finish(caller, input),
    done: (page) => `${page}?tenant=connected`,
    cancelled: declined,
    unfinished: expired,
    // A tenant another Organization connected is a conflict, so taken; anything else, such as a
    // deployment that reads its own tenant, an expired trip.
    refused: (c, page, error) =>
      c.redirect(`${page}?tenant=${error.code === "conflict" ? "taken" : "expired"}`, 302),
  });
}
