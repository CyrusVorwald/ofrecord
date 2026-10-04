import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage, ProjectSkeleton } from "@/components/settings/project";
import { mayRun } from "@/lib/session";
import { templateList } from "@/lib/tables";

/**
 * One project's settings, by its slug, archived or not; the page says when the reader does not
 * configure it. The parameter is not `projectSlug`, which the sidebar reads as the project shown.
 */
export const Route = createFileRoute("/_app/settings/projects/$slug")({
  loader: async ({ context: { projects, queryClient, session }, params }) => {
    const project = projects.find((p) => p.slug === params.slug);
    if (project && mayRun(session, "enable-template", project.id))
      await queryClient.ensureQueryData(templateList(project.id));
  },
  pendingComponent: ProjectSkeleton,
  component: function Page() {
    return <ProjectPage slug={Route.useParams().slug} />;
  },
});
