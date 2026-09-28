import { createFileRoute, notFound } from "@tanstack/react-router";

/** A Project's pages, by its slug; one the person cannot see is not found. */
export const Route = createFileRoute("/_app/projects/$projectSlug")({
  beforeLoad: ({ context, params }) => {
    const project = context.projects.find((p) => p.slug === params.projectSlug);
    if (!project) throw notFound();
    return { project };
  },
});
