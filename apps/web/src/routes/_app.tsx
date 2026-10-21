import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { AppLayout, SignedInNotFound } from "@/components/shell/app-layout";
import { isSignedOut, sessionOptions } from "@/lib/session";
import { actorDirectory, projectList } from "@/lib/tables";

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
      <main className="mx-auto max-w-md pt-10">
        <RouteLoadError what="OfRecord" error={error} level={1} />
      </main>
    ),
  // In the shell, as every page is: a Project the reader cannot see, or one that does not exist.
  // Drawn in place of the shell when a route below threw it, or in the shell's page when no route
  // matched, where `AppLayout` adds no second shell.
  notFoundComponent: SignedInNotFound,
  component: AppLayout,
});
