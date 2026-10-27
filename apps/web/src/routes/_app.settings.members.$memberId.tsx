import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { MemberPage } from "@/components/settings/member-page";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";

/** One member's page: who they are, their roles to change, and what was done to them (wave 7). */
export const Route = createFileRoute("/_app/settings/members/$memberId")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(grantList),
      queryClient.ensureQueryData(projectList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Members">
      <RouteLoadError what="The member" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: function Page() {
    return <MemberPage memberId={Route.useParams().memberId} />;
  },
});
