import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { IntegrationsPage } from "@/components/settings/integrations";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";

/** Every integration in one directory, each linking where it is managed (wave 7, SA-5). */
export const Route = createFileRoute("/_app/settings/integrations")({
  errorComponent: ({ error }) => (
    <SettingsLayout section="Integrations">
      <RouteLoadError what="The integrations" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Integrations" />,
  component: IntegrationsPage,
});
