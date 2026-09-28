import { NONCE_HEADER } from "@ofrecord/schemas/http";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { ErrorMessage } from "./components/error-message";
import { ApiError } from "./lib/api";
import { afterSignedOutRead, isSignedOut, markSessionEnded, signInHere } from "./lib/session";
import { routeTree } from "./routeTree.gen";

/** The response's Content Security Policy nonce, which the router puts on every inline script. */
const cspNonce = createIsomorphicFn()
  .server(() => getRequestHeader(NONCE_HEADER))
  .client(() => undefined);

export function getRouter() {
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        const action = afterSignedOutRead(error, query);
        if (action === "redirect") window.location.assign(signInHere(queryClient));
        else if (action === "notice") markSessionEnded();
      },
    }),
    // A command that finds the session over says so beside its control and keeps what was typed.
    mutationCache: new MutationCache({
      onError: (error) => {
        if (isSignedOut(error)) markSessionEnded();
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        // Once more after a failure the server or the network may not repeat; never after a refusal.
        retry: (failures, error) =>
          failures < 1 && error instanceof ApiError && (error.status === 0 || error.status >= 500),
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
    defaultPendingComponent: () => (
      <div className="flex flex-col gap-3 p-4" aria-busy="true">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
      </div>
    ),
    defaultErrorComponent: ({ error }) => (
      <div className="p-4">
        <ErrorMessage error={error} />
      </div>
    ),
    ...(nonce ? { ssr: { nonce } } : {}),
  });

  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
