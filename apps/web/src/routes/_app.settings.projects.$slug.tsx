import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage, ProjectSkeleton } from "@/components/settings/project";
import { mayRun } from "@/lib/session";
import { formList, objectList, policyList, processList, templateList } from "@/lib/tables";

/**
 * One project's settings, by its slug, archived or not; the page says when the reader does not
 * configure it. The parameter is not `projectSlug`, which the sidebar reads as the project shown.
 */
export const Route = createFileRoute("/_app/settings/projects/$slug")({
  loader: async ({ context: { projects, queryClient, session }, params }) => {
    const project = projects.find((p) => p.slug === params.slug);
    if (!project || project.archived_at) return;
    const processes = mayRun(session, "check-process", project.id);
    await Promise.all([
      processes && queryClient.ensureQueryData(processList(project.id)),
      processes && queryClient.ensureQueryData(objectList(project.id)),
      processes && queryClient.ensureQueryData(formList(project.id)),
      processes && queryClient.ensureQueryData(policyList(project.id)),
      mayRun(session, "enable-template", project.id) &&
        queryClient.ensureQueryData(templateList(project.id)),
    ]);
  },
  pendingComponent: ProjectSkeleton,
  component: function Page() {
    return <ProjectPage slug={Route.useParams().slug} />;
  },
});
