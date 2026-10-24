import { createFileRoute, redirect } from "@tanstack/react-router";

/** A project's processes are listed in its settings (AU-5): this address opens that section. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/settings/projects/$slug",
      params: { slug: params.projectSlug },
      hash: "processes",
      replace: true,
    });
  },
});
