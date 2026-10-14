import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { PermissionsPage, permissionRules } from "@/components/settings/permissions";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administersOrganization } from "@/lib/session";

/** What the assistant and outside clients may do by themselves: modes and rules (ADR 0013, section 9). */
export const Route = createFileRoute("/_app/settings/permissions")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administersOrganization(session)) return;
    await queryClient.ensureQueryData(permissionRules);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Permissions">
      <LoadError what="The permissions" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Permissions" />,
  component: PermissionsPage,
});
