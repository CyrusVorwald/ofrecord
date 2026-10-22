import { createFileRoute } from "@tanstack/react-router";
import { processTabRoute } from "@/components/process/process-page";

/** A process's Cases tab (AU-6): its open cases and the Views pinned on it. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/cases")(
  processTabRoute("cases"),
);
