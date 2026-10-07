import { buttonVariants } from "@ofrecord/ui/components/button";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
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
      {mayRun(session, "create-project") ? (
        <NotHere
          title="No open projects"
          action={
            <Link to="/settings/projects" className={buttonVariants()}>
              New project
            </Link>
          }
        />
      ) : (
        <NotHere
          title="You are not in a project yet"
          description={`An administrator of ${session.organization.name} can add you to one. Its cases appear here once they do.`}
        />
      )}
    </div>
  );
}
