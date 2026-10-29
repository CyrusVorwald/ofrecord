import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { loadProcessTab } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process's Versions tab (AU-6): every version, each with what it changed. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/processes/$processSlug/versions/",
)({
  loader: ({ context: { queryClient, project, session }, params }) =>
    loadProcessTab(queryClient, session, project.id, params.processSlug),
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="versions" />;
  },
});
