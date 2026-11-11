import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { IntegrationsPage } from "@/components/settings/integrations";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import {
  type SlackInstallReturn,
  type SlackSignInReturn,
  slackInstallReturns,
  slackSignInReturns,
} from "@/lib/notifications";
import { optionalOneOf } from "@/lib/search-params";

/**
 * Every integration in one directory, each linking where it is managed (wave 7, SA-5). A Slack trip
 * started here comes back with `slack` saying how it went (slice C).
 */
export const Route = createFileRoute("/_app/settings/integrations")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { slack?: SlackInstallReturn | SlackSignInReturn } =>
    optionalOneOf(search, "slack", [...slackInstallReturns, ...slackSignInReturns]),
  errorComponent: ({ error }) => (
    <SettingsLayout section="Integrations">
      <RouteLoadError what="The integrations" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Integrations" />,
  component: function IntegrationsRoute() {
    return <IntegrationsPage slack={Route.useSearch().slack} />;
  },
});
