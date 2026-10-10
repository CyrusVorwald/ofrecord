import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { NotificationsPage } from "@/components/settings/notifications";
import { SettingsLayout, SettingsSkeleton } from "@/components/settings/settings-layout";
import { notificationPreferencesOptions } from "@/lib/notifications";
import { isMember } from "@/lib/session";

/** How the reader hears of each kind of notice, and the time zone of their daily summary. */
export const Route = createFileRoute("/_app/settings/notifications")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await queryClient.ensureQueryData(notificationPreferencesOptions);
  },
  pendingComponent: () => <SettingsSkeleton section="Notifications" rows={4} />,
  errorComponent: ({ error }) => (
    <SettingsLayout section="Notifications">
      <LoadError what="Your notification settings" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  component: NotificationsPage,
});
