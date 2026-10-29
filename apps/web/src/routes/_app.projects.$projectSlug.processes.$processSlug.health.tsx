import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { loadProcessTab } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process's Health tab (AU-6): how decisions are going, its checks' figures, and its health. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/health")({
  loader: ({ context: { queryClient, project, session }, params }) =>
    loadProcessTab(queryClient, session, project.id, params.processSlug),
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="health" />;
  },
});
