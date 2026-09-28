import { createFileRoute, redirect } from "@tanstack/react-router";
import { NoProjects } from "@/components/empty-states";
import { useSession } from "@/lib/session";

/** Where a signed-in person starts: what waits on them. */
export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ context: { projects } }) => {
    if (projects.length > 0) throw redirect({ to: "/work" });
  },
  component: () => (
    <div className="flex flex-1 p-6">
      <NoProjects organization={useSession().organization.name} />
    </div>
  ),
});
