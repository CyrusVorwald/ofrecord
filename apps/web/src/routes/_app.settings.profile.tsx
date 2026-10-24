import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { ProfilePage } from "@/components/settings/profile";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { notificationPreferencesOptions } from "@/lib/notifications";
import { isMember } from "@/lib/session";

/** The reader's own name, time zone, and sessions (wave 7, SA-13). */
export const Route = createFileRoute("/_app/settings/profile")({
  loader: async ({ context: { queryClient, session } }) => {
    if (isMember(session)) await queryClient.ensureQueryData(notificationPreferencesOptions);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Profile">
      <RouteLoadError what="Your profile" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Profile" />,
  component: ProfilePage,
});
