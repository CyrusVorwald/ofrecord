import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { OrganizationPage, OrganizationSkeleton } from "@/components/settings/organization";
import { SettingsLayout } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { organizationSettingsOptions } from "@/lib/tables";

/** The organization's own settings: the check ceiling. */
export const Route = createFileRoute("/_app/settings/organization")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await queryClient.ensureQueryData(organizationSettingsOptions);
  },
  pendingComponent: OrganizationSkeleton,
  errorComponent: ({ error }) => (
    <SettingsLayout section="Organization">
      <LoadError what="The settings" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  component: OrganizationPage,
});
