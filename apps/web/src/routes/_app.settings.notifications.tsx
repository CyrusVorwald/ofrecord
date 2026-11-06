import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { NotificationsPage } from "@/components/settings/notifications";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { chatIdentitiesOptions, notificationPreferencesOptions } from "@/lib/notifications";
import { optionalString } from "@/lib/search-params";
import { isMember } from "@/lib/session";

/** How the reader hears of each kind of notice, the time zone of their daily summary, and their Teams accounts. */
export const Route = createFileRoute("/_app/settings/notifications")({
  // Slack's sign-in returns here with `slack` saying how it went (wave 7, SA-12).
  validateSearch: (search: Record<string, unknown>): { slack?: string } =>
    optionalString(search, "slack"),
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(notificationPreferencesOptions),
      queryClient.ensureQueryData(chatIdentitiesOptions),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Notifications">
      <RouteLoadError what="Your notification settings" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Notifications" />,
  component: function NotificationsRoute() {
    return <NotificationsPage slack={Route.useSearch().slack} />;
  },
});
