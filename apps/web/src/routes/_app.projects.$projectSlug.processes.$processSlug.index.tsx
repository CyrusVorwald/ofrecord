import { createFileRoute } from "@tanstack/react-router";
import {
  loadProcessPage,
  ProcessPage,
  ProcessPlaceholder,
} from "@/components/process/process-page";

/** A process by its slug: its current version read-only, and its versions; readable by its readers. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")({
  loader: async ({ context: { queryClient, project }, params }) => {
    await loadProcessPage(queryClient, project.id, params.processSlug);
  },
  pendingComponent: () => <ProcessPlaceholder project={Route.useRouteContext().project} />,
  notFoundComponent: () => (
    <ProcessPlaceholder
      project={Route.useRouteContext().project}
      missing="This process does not exist"
    />
  ),
  component: function Page() {
    return (
      <ProcessPage project={Route.useRouteContext().project} slug={Route.useParams().processSlug} />
    );
  },
});
