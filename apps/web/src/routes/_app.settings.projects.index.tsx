import { createFileRoute } from "@tanstack/react-router";
import { ProjectsPage } from "@/components/settings/projects";

/** The projects, creating one, and the way to each one's settings; the shell has read them. */
export const Route = createFileRoute("/_app/settings/projects/")({ component: ProjectsPage });
