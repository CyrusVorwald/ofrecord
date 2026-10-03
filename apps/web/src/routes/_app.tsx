import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { AppShell } from "@/components/shell/app-shell";
import { type StreamStatus, subscribeToEvents } from "@/lib/events";
import { useOnline } from "@/lib/online";
import { isSignedOut, sessionOptions, useSession, useSessionEnded } from "@/lib/session";
import { actorDirectory, projectList, waitingCount } from "@/lib/tables";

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
  pendingComponent: ShellPending,
  errorComponent: ({ error }) =>
    // A first read that finds the session over sends the browser to sign in (router.tsx).
    isSignedOut(error) ? (
      <ShellPending />
    ) : (
      <main className="mx-auto max-w-md p-6 pt-16">
        <ErrorMessage error={error} />
      </main>
    ),
  notFoundComponent: () => (
    <div className="flex flex-col gap-1 p-6 text-sm">
      <h1 className="font-medium">Not found</h1>
      <p className="text-muted-foreground">This page does not exist, or you cannot see it.</p>
    </div>
  ),
  component: AppLayout,
});

function AppLayout() {
  const queryClient = useQueryClient();
  const session = useSession();
  const { items: projects } = useSuspenseQuery(projectList).data;
  // Archived projects are read by address, never offered or defaulted to.
  const open = projects.filter((p) => !p.archived_at);
  const { projectSlug } = useParams({ strict: false });
  const waiting = useQuery(waitingCount).data ?? undefined;
  const [stream, setStream] = useState<StreamStatus>("open");
  const online = useOnline();
  const sessionEnded = useSessionEnded();
  useEffect(() => subscribeToEvents(queryClient, setStream), [queryClient]);

  return (
    <AppShell
      session={session}
      projects={open}
      project={projects.find((p) => p.slug === projectSlug) ?? open[0]}
      waiting={waiting}
      connection={
        sessionEnded
          ? "signed-out"
          : !online
            ? "offline"
            : stream === "down"
              ? "reconnecting"
              : "live"
      }
    >
      <Outlet />
    </AppShell>
  );
}

function ShellPending() {
  return (
    <div className="flex min-h-svh" aria-busy="true">
      <div className="hidden w-64 shrink-0 flex-col gap-3 border-r bg-sidebar p-4 md:flex">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-4 h-3 w-20" />
        <Skeleton className="h-6 w-full" />
      </div>
      <div className="flex flex-1 flex-col">
        <div className="flex h-12 items-center border-b px-4">
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="flex flex-col gap-3 p-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-5 w-3/5" />
        </div>
      </div>
    </div>
  );
}
