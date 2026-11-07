import type { InvalidateQueryFilters, Query, QueryClient } from "@tanstack/react-query";

/** The reads, by hash, already waiting to be read once more after the fetch running now. */
const waiting = new WeakMap<QueryClient, Set<string>>();

/**
 * Marks the reads `filters` names stale without cancelling a read already running, and reads once
 * more, after it lands, a read that was running when this was asked. A fetch that succeeds clears
 * its read's invalidation (TanStack Query's `successState`), so an invalidation that joins it is lost
 * when it lands, and with `staleTime` Infinity the read would stay as the fetch found it, which may
 * be before the change, until some later event. Each read waits once, however often it is asked;
 * a read paused offline waits as one in flight does.
 */
export function staleAfter(queryClient: QueryClient, filters: InvalidateQueryFilters): void {
  // A read paused offline is one on its way too, which goes on once the tab is back online.
  for (const query of queryClient.getQueryCache().findAll(filters))
    if (query.state.fetchStatus !== "idle") readAfterLanding(queryClient, query, filters);
  void queryClient.invalidateQueries(filters, { cancelRefetch: false });
}

function readAfterLanding(
  queryClient: QueryClient,
  query: Query,
  { refetchType }: InvalidateQueryFilters,
) {
  const hashes = waiting.get(queryClient) ?? new Set<string>();
  waiting.set(queryClient, hashes);
  if (hashes.has(query.queryHash)) return;
  hashes.add(query.queryHash);
  const done = () => {
    hashes.delete(query.queryHash);
    unsubscribe();
  };
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed") return done();
    if (event.type !== "updated" || query.state.fetchStatus !== "idle") return;
    done();
    void queryClient.invalidateQueries(
      { queryKey: query.queryKey, exact: true, ...(refetchType && { refetchType }) },
      { cancelRefetch: false },
    );
  });
}
