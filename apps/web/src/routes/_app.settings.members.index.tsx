import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { MembersPage } from "@/components/settings/members";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { validateMembersSearch } from "@/lib/members";
import { administers } from "@/lib/session";
import { grantList, memberList, roleList } from "@/lib/tables";

/** Who is in the organization, inviting someone, and granting and revoking roles. */
export const Route = createFileRoute("/_app/settings/members/")({
  // `invite` opens the invite form, as the Organization's menu and the palette's Invite people do;
  // `q` and `status` are the table's search and filter, so Back undoes them (wave 7, SA-2).
  validateSearch: validateMembersSearch,
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(grantList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Members">
      <RouteLoadError what="The members" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: MembersPage,
});
