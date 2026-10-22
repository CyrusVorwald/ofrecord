import { createFileRoute } from "@tanstack/react-router";
import { PreferencesPage } from "@/components/settings/home-view";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { projectList } from "@/lib/tables";
import { viewList } from "@/lib/views";

/** The reader's own preferences: the home view they land on (wave 7, OWN-1). */
export const Route = createFileRoute("/_app/settings/preferences")({
  loader: async ({ context: { queryClient } }) => {
    const projects = await queryClient.ensureQueryData(projectList);
    await Promise.all(
      projects.items
        .filter((p) => !p.archived_at)
        .map((p) => queryClient.ensureQueryData(viewList(p.id))),
    );
  },
  pendingComponent: () => <SettingsLoading section="Preferences" />,
  component: PreferencesPage,
});
