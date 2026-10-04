import { buttonVariants } from "@ofrecord/ui/components/button";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { NoProjects } from "@/components/empty-states";
import { mayRun, useSession } from "@/lib/session";

/** Where a signed-in person starts: what waits on them, or with no open project, the way to one. */
export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ context: { projects } }) => {
    if (projects.some((p) => !p.archived_at)) throw redirect({ to: "/work" });
  },
  component: Start,
});

function Start() {
  const session = useSession();
  return (
    <div className="flex flex-1 p-6">
      <NoProjects
        organization={session.organization.name}
        create={
          mayRun(session, "create-project") && (
            <Link to="/settings/projects" className={buttonVariants()}>
              New project
            </Link>
          )
        }
      />
    </div>
  );
}
