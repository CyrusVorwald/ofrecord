import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { ExportsPage } from "@/components/settings/exports";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { mayRun } from "@/lib/session";
import { openSearch } from "@/lib/settings-sections";
import { actorDirectory, exportList } from "@/lib/tables";

/** The organization's exports, and the whole organization as one (wave 7, SET-X6). */
export const Route = createFileRoute("/_app/settings/exports")({
  // `open` opens the organization export's confirmation, as the palette asks.
  validateSearch: openSearch,
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayRun(session, "list-exports")) return;
    await Promise.all([
      queryClient.ensureQueryData(exportList),
      queryClient.ensureQueryData(actorDirectory),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Exports">
      <RouteLoadError what="The exports" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Exports" />,
  component: ExportsPage,
});
