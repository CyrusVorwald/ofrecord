import { createFileRoute } from "@tanstack/react-router";
import {
  loadProcessPage,
  ProcessPage,
  ProcessPlaceholder,
} from "@/components/process/process-page";
import { useProject } from "@/lib/tables";

/** A process by its slug: its current version read-only, and its versions; readable by its readers. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")({
  loader: async ({ context: { queryClient, project }, params }) => {
    await loadProcessPage(queryClient, project.id, params.processSlug);
  },
  pendingComponent: () => <ProcessPlaceholder project={useProject()} />,
  notFoundComponent: () => (
    <ProcessPlaceholder project={useProject()} missing="This process does not exist" />
  ),
  component: function Page() {
    return <ProcessPage project={useProject()} slug={Route.useParams().processSlug} />;
  },
});
