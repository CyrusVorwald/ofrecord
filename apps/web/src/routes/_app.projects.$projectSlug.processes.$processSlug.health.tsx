import { createFileRoute } from "@tanstack/react-router";
import { processTabRoute } from "@/components/process/process-page";

/** A process's Health tab (AU-6): how decisions are going, its checks' figures, and its health. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/health")(
  processTabRoute("health"),
);
