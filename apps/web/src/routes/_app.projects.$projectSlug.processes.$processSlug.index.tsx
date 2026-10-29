import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { loadProcessTab } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process by its slug, on its Process tab (AU-6): its current version read-only and its attributes; readable by its readers. Its Cases, Health, and Versions tabs are routes beside it. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")({
  loader: ({ context: { queryClient, project, session }, params }) =>
    loadProcessTab(queryClient, session, project.id, params.processSlug),
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="process" />;
  },
});
