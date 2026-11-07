import { buttonVariants } from "@ofrecord/ui/components/button";
import { queryOptions } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { GettingStarted } from "@/components/start/getting-started";
import { apiFetch } from "@/lib/api";
import { homeRoute } from "@/lib/home";
import { keys } from "@/lib/keys";
import { homeToFollow, mayRun, useSession } from "@/lib/session";

/** Getting started, read each time `/` is opened, so each step ticks as it is done. */
const startChecklist = queryOptions({
  queryKey: keys.startChecklist(),
  queryFn: ({ signal }) => apiFetch("get-start-checklist", {}, { signal }),
  staleTime: 0,
});

/**
 * Where a signed-in person starts (wave 7, OWN-1, CMP-5): before anything is drawn, their home
 * view, as the server resolved it, their own choice, else the organization's, else the Inbox. An
 * administrator of an organization with no case yet gets Getting started instead, until the first
 * case; a person with no open project is told how they get one.
 */
export const Route = createFileRoute("/_app/")({
  beforeLoad: async ({ context: { projects, session, queryClient } }) => {
    if (mayRun(session, "get-start-checklist")) {
      const checklist = await queryClient.fetchQuery(startChecklist);
      if (!checklist.case_started) return { checklist };
    }
    if (projects.some((p) => !p.archived_at))
      throw redirect(homeRoute(await homeToFollow(queryClient, session)));
    return { checklist: undefined };
  },
  component: Start,
});

function Start() {
  const session = useSession();
  const { checklist } = Route.useRouteContext();
  if (checklist) return <GettingStarted checklist={checklist} />;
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
