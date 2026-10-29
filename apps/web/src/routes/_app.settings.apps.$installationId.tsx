import { createFileRoute } from "@tanstack/react-router";
import { AppPage } from "@/components/settings/apps";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { loadApps } from "@/lib/settings";

/** One installed App: what it may do, a version waiting for approval, and uninstalling it (ADR 0014). */
export const Route = createFileRoute("/_app/settings/apps/$installationId")({
  loader: ({ context }) => loadApps(context),
  pendingComponent: () => <SettingsLoading section="Apps" />,
  component: function Page() {
    return <AppPage installationId={Route.useParams().installationId} />;
  },
});
