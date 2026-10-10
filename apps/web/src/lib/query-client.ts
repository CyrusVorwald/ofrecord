import {
  type DefaultError,
  type FetchQueryOptions,
  isCancelledError,
  QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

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
