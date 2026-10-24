import { createFileRoute } from "@tanstack/react-router";
import { ProjectsPage } from "@/components/settings/projects";
import { openSearch } from "@/lib/settings-sections";
import { projectCounts } from "@/lib/tables";

/**
 * The projects, creating one, and the way to each one's settings; the shell has read them. Their
 * counts are read before the page shows, so no row changes once it has (ST-4).
 */
export const Route = createFileRoute("/_app/settings/projects/")({
  validateSearch: openSearch,
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(projectCounts),
  component: ProjectsPage,
});
