import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { processStates } from "@/components/process/process-route";
import { processTabLoader } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process's Cases tab (AU-6): its open cases and the Views pinned on it. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/cases")({
  loader: processTabLoader,
  ...processStates(),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="cases" />;
  },
});
