import { createFileRoute } from "@tanstack/react-router";
import { AppsPage, loadApps } from "@/components/settings/apps";
import { SettingsLoading } from "@/components/settings/settings-layout";

/** The Organization's installed Apps, and installing one (ADR 0014). */
export const Route = createFileRoute("/_app/settings/apps/")({
  loader: ({ context }) => loadApps(context),
  pendingComponent: () => <SettingsLoading section="Apps" />,
  component: AppsPage,
});
