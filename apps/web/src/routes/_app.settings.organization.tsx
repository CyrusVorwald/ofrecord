import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { OrganizationPage } from "@/components/settings/organization";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { organizationSettingsOptions } from "@/lib/tables";

/** The organization's own settings: the working calendar and the check ceiling. */
export const Route = createFileRoute("/_app/settings/organization")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await queryClient.ensureQueryData(organizationSettingsOptions);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Organization">
      <RouteLoadError what="The settings" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Organization" />,
  component: OrganizationPage,
});
