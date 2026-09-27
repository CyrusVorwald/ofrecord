import { NONCE_HEADER } from "@ofrecord/schemas/http";
import { QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { routeTree } from "./routeTree.gen";

/**
 * The Content Security Policy nonce the API minted for this response and forwarded in
 * `NONCE_HEADER` (apps/api/src/web-app.ts). The router puts it on every inline script it renders
 * and `HeadContent` writes it to `meta[property="csp-nonce"]`, where the client router reads it.
 */
const cspNonce = createIsomorphicFn()
  .server(() => getRequestHeader(NONCE_HEADER))
  .client(() => undefined);

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      // Reads resolve from cache; freshness comes from the event stream (src/lib/events.ts) and reconnects.
      queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: 1 },
    },
  });

  const nonce = cspNonce();
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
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
