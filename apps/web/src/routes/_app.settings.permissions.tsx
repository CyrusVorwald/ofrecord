import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { PermissionsPage } from "@/components/settings/permissions";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { setsPermissions } from "@/lib/session";
import { oauthClientList, permissionRules } from "@/lib/settings";
import { projectList } from "@/lib/tables";

/**
 * What the assistant and outside clients may do by themselves: modes and rules (ADR 0013, section
 * 9), with the allowed clients and the Projects they name by name.
 */
export const Route = createFileRoute("/_app/settings/permissions")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!setsPermissions(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(permissionRules),
      queryClient.ensureQueryData(oauthClientList),
      queryClient.ensureQueryData(projectList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Permissions">
      <RouteLoadError what="The permissions" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Permissions" />,
  component: PermissionsPage,
});
