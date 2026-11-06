import type { PermissionName } from "@ofrecord/schemas/lists";
import { createFileRoute } from "@tanstack/react-router";
import { ProjectsPage } from "@/components/settings/projects";
import { openSearch } from "@/lib/settings-sections";
import { projectCounts, templateList } from "@/lib/tables";

/**
 * The projects, creating one, and the way to each one's settings; the shell has read them. Their
 * counts are read before the page shows, so no row changes once it has (ST-4).
 */
export const Route = createFileRoute("/_app/settings/projects/")({
  validateSearch: openSearch,
  loader: ({ context: { queryClient, session } }) =>
    Promise.all([
      queryClient.ensureQueryData(projectCounts),
      // New project's Start from, read before its dialog opens, so it lands under no one (review S15).
      ...((
        ["org.definitions.manage", "project.definitions.manage"] satisfies PermissionName[]
      ).every((p) => session.permissions.organization.includes(p))
        ? [queryClient.ensureQueryData(templateList())]
        : []),
    ]),
  component: ProjectsPage,
});
