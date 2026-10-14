import { buttonVariants } from "@ofrecord/ui/components/button";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, useParams } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { AppShell } from "@/components/shell/app-shell";
import { PageHeader } from "@/components/shell/page-header";
import { type StreamStatus, subscribeToEvents } from "@/lib/events";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useReportTimeZone } from "@/lib/notifications";
import { doubtConnection, useOnline, useWaitingWrites, watchConnectivity } from "@/lib/online";
import { isSignedOut, sessionOptions, useSession, useSessionEnded } from "@/lib/session";
import { actorDirectory, inboxCount, projectList } from "@/lib/tables";

/** Every signed-in page, rendered in the browser, with the session, Projects, and event stream. */
export const Route = createFileRoute("/_app")({
  ssr: false,
  beforeLoad: async ({ context: { queryClient } }) => {
    const [session, projects] = await Promise.all([
      queryClient.ensureQueryData(sessionOptions),
      queryClient.ensureQueryData(projectList),
    ]);
    return { session, projects: projects.items };
  },
  loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(actorDirectory),
  pendingComponent: PageLoading,
  errorComponent: ({ error }) =>
    // A first read that finds the session over sends the browser to sign in (router.tsx).
    isSignedOut(error) ? (
      <PageLoading />
    ) : (
      <main className="mx-auto max-w-md p-6 pt-16">
        <ErrorMessage error={error} />
      </main>
    ),
  // In the shell, as every page is: a Project the reader cannot see, or one that does not exist.
  notFoundComponent: () => (
    <AppLayout>
      <PageHeader crumbs={[{ label: "Not found" }]} />
      <div className="flex flex-1 p-6">
        <NotHere
          title="Not found"
          description="This page does not exist, or you cannot see it."
          action={
            <Link to="/inbox" className={buttonVariants({ variant: "outline", touch: true })}>
              Back to inbox
            </Link>
          }
        />
      </div>
    </AppLayout>
  ),
  component: AppLayout,
});

function AppLayout({ children = <Outlet /> }: { children?: ReactNode }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const { items: projects } = useSuspenseQuery(projectList).data;
  // Archived projects are read by address, never offered or defaulted to.
  const open = projects.filter((p) => !p.archived_at);
  const { projectSlug } = useParams({ strict: false });
  const unread = useQuery(inboxCount).data;
  const [stream, setStream] = useState<StreamStatus>("open");
  const online = useOnline();
  const sessionEnded = useSessionEnded();
  useEffect(watchConnectivity, []);
  useEffect(
    () =>
      subscribeToEvents(queryClient, (status) => {
        setStream(status);
        // A stream that dropped may mean the connection did: the app asks its server.
        if (status === "down") doubtConnection();
      }),
    [queryClient],
  );
  const waiting = useWaitingWrites(queryClient);
  // The waiting changes are in this tab alone: leaving asks first.
  useLeaveGuard(queryClient, waiting > 0 || !online);
  useReportTimeZone(queryClient, session);

  return (
    <AppShell
      session={session}
      projects={open}
      project={projects.find((p) => p.slug === projectSlug) ?? open[0]}
      unread={unread}
      waiting={waiting}
      connection={
        sessionEnded
          ? "signed-out"
          : !online
            ? navigator.onLine
              ? "unreachable"
              : "offline"
            : stream === "down"
              ? "reconnecting"
              : "live"
      }
    >
      {children}
    </AppShell>
  );
}
