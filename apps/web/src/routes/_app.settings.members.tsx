import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { MembersPage } from "@/components/settings/members";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { grantList, memberList, roleList } from "@/lib/tables";

/** Who is in the organization, inviting someone, and granting and revoking roles. */
export const Route = createFileRoute("/_app/settings/members")({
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
      <LoadError what="The members" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: MembersPage,
});
