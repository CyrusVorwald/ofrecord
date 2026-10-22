import { createFileRoute } from "@tanstack/react-router";
import { processTabRoute } from "@/components/process/process-page";

/** A process's Versions tab (AU-6): every version, each with what it changed. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/processes/$processSlug/versions/",
)(processTabRoute("versions"));
