import { createFileRoute } from "@tanstack/react-router";
import { MemberPage } from "@/components/settings/member-page";
import { loadMembers, MembersLoadError } from "@/components/settings/members";
import { SettingsLoading } from "@/components/settings/settings-layout";

/** One member's page: who they are, their roles to change, and what was done to them (wave 7). */
export const Route = createFileRoute("/_app/settings/members/$memberId")({
  loader: ({ context }) => loadMembers(context),
  errorComponent: ({ error }) => <MembersLoadError what="The member" error={error} />,
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: function Page() {
    return <MemberPage memberId={Route.useParams().memberId} />;
  },
});
