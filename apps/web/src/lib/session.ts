import type { QueryClient } from "@tanstack/react-query";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { ApiError, apiFetch, type Output } from "./api";
import { keys } from "./keys";

export type Session = Output<"whoami">;

export const sessionOptions = queryOptions({
  queryKey: keys.session(),
  queryFn: ({ signal }) => apiFetch("whoami", {}, { signal }),
});

export const useSession = () => useSuspenseQuery(sessionOptions).data;

/** Sign-in, coming back to `returnTo`, in the Organization the last session named if there was one. */
export function signInUrl(returnTo: string, organization?: string): string {
  const query = new URLSearchParams({ return_to: returnTo });
  if (organization) query.set("organization", organization);
  return `/auth/sign-in?${query}`;
}

export const isSignedOut = (error: unknown): boolean =>
  error instanceof ApiError && error.code === "not_signed_in";

/** Sign-in from this page, in the Organization the session named. */
export function signInHere(queryClient: QueryClient): string {
  const organization = queryClient.getQueryData<Session>(keys.session())?.organization.slug;
  return signInUrl(`${window.location.pathname}${window.location.search}`, organization);
}

/**
 * What a read that found the session over does. A page's first read of something, as a route
 * loads, sends the browser to sign in. A read of something already on screen, or a preview asked
 * for while the person works, leaves the page and what they typed alone, and the shell says so.
 */
export function afterSignedOutRead(
  error: unknown,
  query: { queryKey: readonly unknown[]; state: { data: unknown } },
) {
  if (!isSignedOut(error)) return null;
  return query.state.data === undefined && query.queryKey[2] !== "preview" ? "redirect" : "notice";
}

let sessionEnded = false;
const listeners = new Set<() => void>();

export function markSessionEnded() {
  sessionEnded = true;
  for (const listener of listeners) listener();
}

export const useSessionEnded = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sessionEnded,
    () => false,
  );
