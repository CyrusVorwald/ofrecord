import { NONCE_HEADER } from "@ofrecord/schemas/http";
import { installedFirst, installLayerHistory } from "@ofrecord/ui/lib/layer-history";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { RoutePending } from "./components/page-loading";
import { PageError } from "./components/shell/page-error";
import { noteArrival } from "./lib/back";
import { installEntryMemory } from "./lib/entry-memory";
import { focusArrival, noteNavigationStart } from "./lib/focus";
import { createQueryClient } from "./lib/query-client";
import { parseSearch } from "./lib/search-params";
import { loadFoundSignedOut, signInHere } from "./lib/session";
import { announceArrival } from "./lib/title";
// biome-ignore lint/suspicious/noImportCycles: the generated route tree imports this file's getRouter type for its Register
import { routeTree } from "./routeTree.gen";

/** The response's Content Security Policy nonce, which the router puts on every inline script. */
const cspNonce = createIsomorphicFn()
  .server(() => getRequestHeader(NONCE_HEADER))
  .client(() => undefined);

export function getRouter() {
  const queryClient = createQueryClient();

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
    // A search in an address is read as the text written (search-params.ts).
    parseSearch,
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
  // What the tab remembers of an entry follows it when it is replaced.
  if (typeof window !== "undefined") installEntryMemory(router.history);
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
