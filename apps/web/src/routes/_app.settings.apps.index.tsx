import { createFileRoute } from "@tanstack/react-router";
import { AppsPage } from "@/components/settings/apps";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { loadApps } from "@/lib/settings";
import { openSearch } from "@/lib/settings-sections";

/** The Organization's installed Apps, and installing one (ADR 0014). */
export const Route = createFileRoute("/_app/settings/apps/")({
  // `open` opens the page action's form, as the palette asks (wave 7, SET-X1).
  validateSearch: openSearch,
  loader: ({ context }) => loadApps(context),
  pendingComponent: () => <SettingsLoading section="Apps" />,
  component: AppsPage,
});
