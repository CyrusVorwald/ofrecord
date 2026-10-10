import { NONCE_HEADER } from "@ofrecord/schemas/http";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { ErrorMessage } from "./components/error-message";
import { PageLoading } from "./components/page-loading";
import { retryTransient } from "./lib/api";
import { focusArrival } from "./lib/focus";
import { isSignedOut, loadFoundSignedOut, setSessionEnded, signInHere } from "./lib/session";
import { routeTree } from "./routeTree.gen";

/** The response's Content Security Policy nonce, which the router puts on every inline script. */
const cspNonce = createIsomorphicFn()
  .server(() => getRequestHeader(NONCE_HEADER))
  .client(() => undefined);

export function getRouter() {
  // A read or a command that finds the session over leaves the page, and what was typed, in place.
  const signedOut = (error: unknown) => {
    if (isSignedOut(error)) setSessionEnded(true);
  };
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: signedOut, onSuccess: () => setSessionEnded(false) }),
    mutationCache: new MutationCache({ onError: signedOut }),
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        // The event stream resumes from its cursor and the store reads what it missed, so coming
        // back online reads nothing else again (ADR 0011).
        refetchOnReconnect: false,
        retry: retryTransient,
      },
    },
  });

  const nonce = cspNonce();
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    // A read that answers within 300 ms shows nothing; a slower one shows the loading bar for at
    // least 500 ms, so it never flashes (Linear).
    defaultPendingMs: 300,
    defaultPendingMinMs: 500,
    defaultPendingComponent: PageLoading,
    defaultErrorComponent: ({ error }) => (
      <div className="p-4">
        <ErrorMessage error={error} />
      </div>
    ),
    ...(nonce ? { ssr: { nonce } } : {}),
  });

  setupRouterSsrQueryIntegration({ router, queryClient });
  // Only a page's load sends the browser to sign in; from the second page on, focus never falls to
  // the page's body.
  router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
    if (loadFoundSignedOut(router.state.matches)) window.location.assign(signInHere(queryClient));
    else if (fromLocation) focusArrival(fromLocation.pathname !== toLocation.pathname);
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
