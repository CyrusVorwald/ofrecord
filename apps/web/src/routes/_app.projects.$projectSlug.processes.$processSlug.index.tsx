import { createFileRoute } from "@tanstack/react-router";
import { ProcessPage } from "@/components/process/process-page";
import { processStates } from "@/components/process/process-route";
import { processTabLoader } from "@/lib/processes";
import { useProject } from "@/lib/tables";

/** A process by its slug, on its Process tab (AU-6): its current version read-only and its attributes; readable by its readers. Its Cases, Health, and Versions tabs are routes beside it. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")({
  loader: processTabLoader,
  ...processStates(),
  component: function Page() {
    const { processSlug } = Route.useParams();
    return <ProcessPage project={useProject()} slug={processSlug} tab="process" />;
  },
});
