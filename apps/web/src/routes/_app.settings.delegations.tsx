import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { DelegationsPage } from "@/components/settings/delegations";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { mayDelegate } from "@/lib/session";
import { openSearch } from "@/lib/settings-sections";
import { delegationList, grantList, memberList, projectList, roleList } from "@/lib/tables";

/** Delegating one's decisions for a period, and revoking a delegation (2). */
export const Route = createFileRoute("/_app/settings/delegations")({
  // `open` opens the page action's form, as the palette asks (wave 7, SET-X1).
  // `away` opens it on All my projects, as the user menu's Set yourself away does (SA-6).
  validateSearch: (search: Record<string, unknown>): { open?: true; away?: true } => ({
    ...openSearch(search),
    ...(search.away === true || search.away === "true" ? { away: true as const } : {}),
  }),
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayDelegate(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(delegationList),
      queryClient.ensureQueryData(memberList),
      // Whom a delegate can act for in each project, from their grants (the Delegate form).
      queryClient.ensureQueryData(grantList),
      queryClient.ensureQueryData(roleList),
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
