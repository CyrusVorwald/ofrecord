import { createFileRoute } from "@tanstack/react-router";
import { processTabRoute } from "@/components/process/process-page";

/** A process by its slug, on its Process tab (AU-6): its current version read-only and its attributes; readable by its readers. Its Cases, Health, and Versions tabs are routes beside it. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/")(
  processTabRoute("process"),
);
