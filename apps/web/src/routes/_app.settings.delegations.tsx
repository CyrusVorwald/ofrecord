import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { DelegationsPage } from "@/components/settings/delegations";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { mayDelegate } from "@/lib/session";
import { delegationList, memberList, projectList } from "@/lib/tables";

/** Delegating one's decisions for a period, and revoking a delegation (2). */
export const Route = createFileRoute("/_app/settings/delegations")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayDelegate(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(delegationList),
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(projectList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Delegations">
      <RouteLoadError what="The delegations" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Delegations" />,
  component: DelegationsPage,
});
