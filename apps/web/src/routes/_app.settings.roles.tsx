import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { RolesPage } from "@/components/settings/roles";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";

/** What each role allows and who holds it, read only (wave 7, SA-4). */
export const Route = createFileRoute("/_app/settings/roles")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(grantList),
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(projectList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Roles">
      <RouteLoadError what="The roles" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Roles" />,
  component: RolesPage,
});
