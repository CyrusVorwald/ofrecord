import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { processStates } from "@/components/process/process-route";
import { processTabLoader } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process's Versions tab (AU-6): every version, each with what it changed. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/processes/$processSlug/versions/",
)({
  loader: processTabLoader,
  ...processStates(),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="versions" />;
  },
});
