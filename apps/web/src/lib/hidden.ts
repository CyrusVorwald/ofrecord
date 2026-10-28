import { useQuery } from "@tanstack/react-query";
import { apiFetch, type Input } from "./api";
import { keys } from "./keys";

// Lists say what they hide, as Linear's do: "6 issues hidden by filters · Clear Filters" under the
// last row (docs/client-architecture.md, The case list, Views, and My work).

/** The counted lists whose filters can hide rows. */
type Counted = "list-cases" | "list-assignments" | "list-inbox";

/** How many rows the filters hide: the unfiltered count less the filtered one, never below none. */
export const hiddenCount = (unfiltered: number | undefined, shown: number | undefined): number =>
  unfiltered === undefined || shown === undefined ? 0 : Math.max(0, unfiltered - shown);

/**
 * How many rows a counted list holds, read one row to a page so only its count is read; unknown
 * while `input` is undefined or the read is on its way.
 */
export function useListCount<N extends Counted>(
  operation: N,
  input: Input<N> | undefined,
  options: { enabled?: boolean; staleTime?: number } = {},
) {
  return (
    useQuery({
      ...(options.staleTime ? { staleTime: options.staleTime } : {}),
      queryKey: keys.unfilteredCount(operation, input ?? {}),
      queryFn: async ({ signal }) => {
        const page = await apiFetch(operation, { ...(input as object), limit: 1 } as Input<N>, {
          signal,
        });
        return (page as { total: number | null }).total;
      },
      enabled: input !== undefined && options.enabled !== false,
    }).data ?? undefined
  );
}

/**
 * How many rows a list's filters hide: the same list read without them, `unfiltered`, counted,
 * less `shown`, the filtered list's own count. Nothing is read while `unfiltered` is undefined,
 * the list unfiltered.
 */
export function useHiddenByFilters<N extends Counted>(
  operation: N,
  unfiltered: Input<N> | undefined,
  shown: number | undefined,
): number {
  const count = useListCount(operation, unfiltered);
  return unfiltered === undefined ? 0 : hiddenCount(count, shown);
}
