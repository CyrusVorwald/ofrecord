/**
 * What the settings pages' route loaders read, kept out of the pages' own modules: a loader's
 * import goes into the route's reference file, which every first load holds, so a query option
 * defined in a page's module took the whole page with it (quality web.md G-1).
 */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { everyPage } from "./collections";
import { keys, readFreshness, tableFreshness } from "./keys";
import { mayRun, type Session } from "./session";
import { installationList, projectList } from "./tables";

/** The rules and modes that say what clients may do by themselves (ADR 0013, section 9). */
export const permissionRules = queryOptions({
  queryKey: keys.lists("permission-rules"),
  staleTime: tableFreshness["permission-rules"].ms,
  queryFn: ({ signal }) => apiFetch("list-permission-rules", {}, { signal }),
});

/** The organization's allowed clients, which rules and checks name by their names. */
export const oauthClientList = queryOptions({
  queryKey: keys.lists("oauth-clients"),
  staleTime: tableFreshness["oauth-clients"].ms,
  queryFn: ({ signal }) => everyPage("list-oauth-clients", {}, signal),
});

/** The reader's own connections: each MCP or OAuth client they signed in to here. */
export const connectionList = queryOptions({
  queryKey: keys.lists("connections"),
  staleTime: tableFreshness.connections.ms,
  queryFn: ({ signal }) => everyPage("list-connections", {}, signal),
});

/** The reader's connected accounts the assistant searches as context. */
export const contextAccounts = () =>
  queryOptions({
    queryKey: keys.contextAccounts(),
    staleTime: readFreshness.contextAccounts.ms,
    queryFn: ({ signal }) => apiFetch("list-context-accounts", {}, { signal }),
  });

/** What the apps' pages read before they show, for whoever may install an app. */
export async function loadApps({
  queryClient,
  session,
}: {
  queryClient: QueryClient;
  session: Session;
}): Promise<void> {
  if (!mayRun(session, "install-app")) return;
  await Promise.all([
    queryClient.ensureQueryData(installationList),
    queryClient.ensureQueryData(projectList),
  ]);
}
