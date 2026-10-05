import { createFileRoute, notFound } from "@tanstack/react-router";
import {
  loadProcessPage,
  ProcessPlaceholder,
  VersionPage,
} from "@/components/process/process-page";
import { useProject } from "@/lib/tables";

/** One version of a process by its number, read-only; a number no version has is not found. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/processes/$processSlug/versions/$number",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { versions } = await loadProcessPage(queryClient, project.id, params.processSlug);
    if (!versions.some((v) => String(v.version_number) === params.number)) throw notFound();
  },
  pendingComponent: () => <ProcessPlaceholder project={useProject()} />,
  notFoundComponent: () => (
    <ProcessPlaceholder project={useProject()} missing="This process or version does not exist" />
  ),
  component: function Page() {
    const { processSlug, number } = Route.useParams();
    const project = useProject();
    return <VersionPage project={project} slug={processSlug} number={Number(number)} />;
  },
});
