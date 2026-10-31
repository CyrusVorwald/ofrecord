import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { processStates } from "@/components/process/process-route";
import { processTabLoader } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process's Health tab (AU-6): how decisions are going, its checks' figures, and its health. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/health")({
  loader: processTabLoader,
  ...processStates(),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="health" />;
  },
});
