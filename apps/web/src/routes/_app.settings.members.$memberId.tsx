import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { MemberPage } from "@/components/settings/member-page";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { loadMembers } from "@/lib/members";

/** One member's page: who they are, their roles to change, and what was done to them (wave 7). */
export const Route = createFileRoute("/_app/settings/members/$memberId")({
  loader: ({ context }) => loadMembers(context),
  errorComponent: ({ error }) => (
    <SettingsLayout section="Members">
      <RouteLoadError what="This member" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Members" />,
  component: function Page() {
    return <MemberPage memberId={Route.useParams().memberId} />;
  },
});
