import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { OrganizationPage } from "@/components/settings/organization";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administers } from "@/lib/session";
import { documentTypeList, organizationSettingsOptions } from "@/lib/tables";

/**
 * The organization's own settings: the working calendar and the check ceiling. Slack's and
 * Microsoft's returns land here with `slack` or `tenant` saying how they went (wave 7, SA-12).
 */
export const Route = createFileRoute("/_app/settings/organization")({
  validateSearch: (search: Record<string, unknown>): { slack?: string; tenant?: string } => ({
    ...(typeof search.slack === "string" ? { slack: search.slack } : {}),
    ...(typeof search.tenant === "string" ? { tenant: search.tenant } : {}),
  }),
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(organizationSettingsOptions),
      queryClient.ensureQueryData(documentTypeList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Organization">
      <RouteLoadError what="The settings" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Organization" />,
  component: function OrganizationRoute() {
    const { slack, tenant } = Route.useSearch();
    return <OrganizationPage slack={slack} tenant={tenant} />;
  },
});
