import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { MembersPage } from "@/components/settings/members";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { loadMembers, validateMembersSearch } from "@/lib/members";

/** Who is in the organization, inviting someone, and changing and removing their roles. */
export const Route = createFileRoute("/_app/settings/members/")({
  // `invite` opens the invite dialog, as the Organization's menu and the palette's Invite people
  // do; `q` and `status` are the table's search and filter, so Back undoes them (wave 7, SA-2).
  validateSearch: validateMembersSearch,
  loader: ({ context }) => loadMembers(context),
  errorComponent: ({ error }) => (
    <SettingsLayout section="Members">
      <RouteLoadError what="The members" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: MembersPage,
});
