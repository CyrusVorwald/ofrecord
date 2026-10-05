import { createFileRoute } from "@tanstack/react-router";
import {
  loadProcessAttributes,
  loadProcessPage,
  ProcessPage,
} from "@/components/process/process-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/** A process by its slug: its current version read-only, and its versions; readable by its readers. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { process } = await loadProcessPage(queryClient, project.id, params.processSlug);
    await loadProcessAttributes(queryClient, project.id, process.id);
  },
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    return <ProcessPage project={useProject()} slug={Route.useParams().processSlug} />;
  },
});
