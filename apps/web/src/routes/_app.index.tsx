import { createFileRoute, redirect } from "@tanstack/react-router";
import { NoProjects } from "@/components/empty-states";
import { useSession } from "@/lib/session";

/** Where a signed-in person starts: their first Project's cases. */
export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ context: { projects } }) => {
    const [first] = projects;
    if (first) {
      throw redirect({ to: "/projects/$projectSlug/cases", params: { projectSlug: first.slug } });
    }
  },
  component: () => (
    <div className="flex flex-1 p-6">
      <NoProjects organization={useSession().organization.name} />
    </div>
  ),
});
