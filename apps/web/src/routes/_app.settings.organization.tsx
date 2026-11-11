import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { OrganizationPage } from "@/components/settings/organization";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import {
  chatWorkspacesOptions,
  type SlackInstallReturn,
  slackInstallReturns,
} from "@/lib/notifications";
import { optionalOneOf, optionalString } from "@/lib/search-params";
import { administers, mayRun } from "@/lib/session";
import { documentTypeList, organizationSettingsOptions } from "@/lib/tables";

/**
 * The organization's own settings: the working calendar and the check ceiling. Slack's and
 * Microsoft's returns land here with `slack` or `tenant` saying how they went (wave 7, SA-12). Slack's
 * workspaces are read with the page, so their section never arrives after it and a failed read
 * says so (D-4).
 */
export const Route = createFileRoute("/_app/settings/organization")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { slack?: SlackInstallReturn; tenant?: string } => ({
    ...optionalOneOf(search, "slack", slackInstallReturns),
    ...optionalString(search, "tenant"),
  }),
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(organizationSettingsOptions),
      queryClient.ensureQueryData(documentTypeList),
      mayRun(session, "add-chat-workspace") && queryClient.ensureQueryData(chatWorkspacesOptions),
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
