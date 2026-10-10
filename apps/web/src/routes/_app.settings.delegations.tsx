import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { DelegationsPage } from "@/components/settings/delegations";
import { SettingsLayout, SettingsSkeleton } from "@/components/settings/settings-layout";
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
  pendingComponent: () => <SettingsSkeleton section="Delegations" rows={2} />,
  errorComponent: ({ error }) => (
    <SettingsLayout section="Delegations">
      <LoadError what="The delegations" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  component: DelegationsPage,
});
