import {
  type DefaultError,
  type FetchQueryOptions,
  isCancelledError,
  MutationCache,
  QueryCache,
  QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { retryDelay, retryTransient } from "./api";
import { isSignedOut, setSessionEnded } from "./session";

// A read a route's loader waits on must never fail because something else let go of it
// (docs/client-architecture.md, Read path). TanStack Query cancels a read in flight once the last
// component watching it unmounts, when its function took the request's signal, and every read
// here does. React unmounts a part of the page while a route suspends, so on a slow network a
// read the loader waits on was cancelled under it, and the page showed its error.

/** How many times a read is asked for in all, when each is cancelled under it. */
const CANCELLED_TRIES = 3;

/** `read`, asked again when it was cancelled rather than refused, up to `tries` times in all. */
export async function despiteCancel<T>(read: () => Promise<T>, tries = CANCELLED_TRIES) {
  for (let left = tries; ; left--) {
    try {
      return await read();
    } catch (error) {
      if (!isCancelledError(error) || left <= 1) throw error;
    }
  }
}

/**
 * The app's query client: a read fetched for a caller who waits on it (`fetchQuery`, and so
 * `ensureQueryData`, `ensureInfiniteQueryData`, and the prefetches) is asked again when another
 * component's leaving cancelled it, so a loader never fails on a read no one refused.
 */
export class LoaderQueryClient extends QueryClient {
  override fetchQuery<
    TQueryFnData,
    TError = DefaultError,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = never,
  >(
    options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  ): Promise<TData> {
    return despiteCancel(() => super.fetchQuery(options));
  }
}

/**
 * The app's query client as the router makes it, and the tests that meet its handlers: a read, a
 * write or an ask that finds the session over leaves the page, and what was typed, in place, and
 * says the session ended; the next read that succeeds says it no longer is.
 */
export function createQueryClient(): QueryClient {
  const signedOut = (error: unknown) => {
    if (isSignedOut(error)) setSessionEnded(true);
  };
  return new LoaderQueryClient({
    queryCache: new QueryCache({ onError: signedOut, onSuccess: () => setSessionEnded(false) }),
    mutationCache: new MutationCache({ onError: signedOut }),
    defaultOptions: {
      queries: {
        // Events make a read stale (src/lib/events.ts); a read no event covers names its timer in
        // the freshness table (src/lib/keys.ts).
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnWindowFocus: false,
        // The event stream resumes from its cursor and the store reads what it missed, so coming
        // back online reads nothing else again (ADR 0011).
        refetchOnReconnect: false,
        retry: retryTransient,
        retryDelay,
      },
    },
  });
}
