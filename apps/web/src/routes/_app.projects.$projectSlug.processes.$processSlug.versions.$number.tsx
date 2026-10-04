import { createFileRoute, notFound } from "@tanstack/react-router";
import {
  loadProcessPage,
  ProcessPlaceholder,
  VersionPage,
} from "@/components/process/process-page";

/** One version of a process by its number, read-only; a number no version has is not found. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/processes/$processSlug/versions/$number",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { versions } = await loadProcessPage(queryClient, project.id, params.processSlug);
    if (!versions.some((v) => String(v.version_number) === params.number)) throw notFound();
  },
  pendingComponent: () => <ProcessPlaceholder project={Route.useRouteContext().project} />,
  notFoundComponent: () => (
    <ProcessPlaceholder
      project={Route.useRouteContext().project}
      missing="This version does not exist"
    />
  ),
  component: function Page() {
    const { processSlug, number } = Route.useParams();
    const { project } = Route.useRouteContext();
    return <VersionPage project={project} slug={processSlug} number={Number(number)} />;
  },
});
