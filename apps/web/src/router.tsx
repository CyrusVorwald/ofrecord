import { NONCE_HEADER } from "@ofrecord/schemas/http";
import { installedFirst, installLayerHistory } from "@ofrecord/ui/lib/layer-history";
import { MutationCache, QueryCache, type QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { RoutePending } from "./components/page-loading";
import { PageError } from "./components/shell/page-error";
import { retryTransient } from "./lib/api";
import { noteArrival } from "./lib/back";
import { focusArrival, noteNavigationStart } from "./lib/focus";
import { LoaderQueryClient } from "./lib/query-client";
import { isSignedOut, loadFoundSignedOut, setSessionEnded, signInHere } from "./lib/session";
import { announceArrival } from "./lib/title";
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
  const queryClient: QueryClient = new LoaderQueryClient({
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
  // Layers' history entries are wrapped before the router's history, so a navigation from an open
  // layer takes its entry's place and one asked for as a layer closes waits for its step back.
  if (typeof window !== "undefined") {
    installLayerHistory();
    // Something wrapped pushState first (an extension, a script): the layers still work, Back in a
    // stack may cost an extra press. Said loudly in development and tests, logged in production.
    if (!installedFirst()) {
      const said = "The layers' history must wrap the browser's before the router.";
      if (import.meta.env.PROD) console.error(said);
      else throw new Error(said);
    }
  }
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    // A read that answers within a second shows nothing, and the page left stays; a slower one shows
    // the loading bar for at least 500 ms, so it never flashes (Linear; the parity audit measured
    // most slow reads at about 870 ms, which a shorter wait made the bar flash on).
    defaultPendingMs: 1000,
    defaultPendingMinMs: 500,
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: PageError,
    ...(nonce ? { ssr: { nonce } } : {}),
  });

  setupRouterSsrQueryIntegration({ router, queryClient });
  // Only a page's load sends the browser to sign in; from the second page on, focus never falls to
  // the page's body.
  // What asked for a navigation, before it can move focus: a document's way back (document-viewer).
  router.subscribe("onBeforeNavigate", noteNavigationStart);
  router.subscribe("onResolved", ({ fromLocation, toLocation }) => {
    noteArrival(fromLocation, toLocation);
    if (loadFoundSignedOut(router.state.matches)) window.location.assign(signInHere(queryClient));
    else if (fromLocation) {
      const another = fromLocation.pathname !== toLocation.pathname;
      // Focus on the page's name says where the reader is; anywhere else, the title is said.
      if (!focusArrival(another) && another) announceArrival();
    }
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
