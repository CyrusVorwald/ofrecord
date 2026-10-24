import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { AppLayout, SignedInNotFound } from "@/components/shell/app-layout";
import { setSingleKeys } from "@/lib/actions";
import { preloadChecks } from "@/lib/api";
import { newCaseSearch } from "@/lib/new-case";
import { openGroups } from "@/lib/remembered";
import { isSignedOut, sessionOptions } from "@/lib/session";
import { actorDirectory, objectList, projectList } from "@/lib/tables";

/** Every signed-in page, rendered in the browser, with the session, Projects, and event stream. */
export const Route = createFileRoute("/_app")({
  ssr: false,
  // New case over any page (wave 7, CT-4): its Project and process, masked as New case's address.
  validateSearch: newCaseSearch,
  beforeLoad: async ({ context: { queryClient } }) => {
    const [session, projects] = await Promise.all([
      queryClient.ensureQueryData(sessionOptions),
      queryClient.ensureQueryData(projectList),
    ]);
    // The person's single keys are set before the shell draws, so no key is heard before it (KB-7).
    setSingleKeys(session.member?.single_key_shortcuts ?? true);
    // The contracts a form is checked by load once the page is idle (owner, 24 October).
    preloadChecks();
    return { session, projects: projects.items };
  },
  // The places of each Project group the sidebar shows open are read with the shell, so its rows
  // are there as it draws instead of arriving under the reader (walkthrough T1, ST-3).
  loader: ({ context: { queryClient, session, projects }, params }) =>
    Promise.all([
      queryClient.ensureQueryData(actorDirectory),
      ...openGroups(
        session,
        projects,
        projects.filter((p) => !p.archived_at),
        (params as { projectSlug?: string }).projectSlug,
      ).map((p) => queryClient.ensureQueryData(objectList(p.id))),
    ]),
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
