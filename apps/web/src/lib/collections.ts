import type { OperationName } from "@ofrecord/schemas/operations";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { keys } from "./keys";

// One table's rows as the UI reads them, the facade Phase 3 backs with replicated collections (docs/client-architecture.md).

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

type RowOf<L extends OperationName> = Output<L> extends Page<infer R> ? R : never;
/** A list's parameters: its input less the cursor, which the collection moves. */
type ListParams<L extends OperationName> = Omit<Input<L>, "cursor">;

export function defineCollection<L extends OperationName>(table: string, list: L) {
  const page = (params: ListParams<L>, cursor: string | undefined, signal: AbortSignal) =>
    apiFetch(list, { ...params, cursor } as Input<L>, { signal }) as Promise<
      Output<L> & Page<RowOf<L>>
    >;
  return {
    /**
     * Every page, read in turn into one, with what else the first page says; for the small lists
     * a screen needs whole.
     */
    listOptions: (params: ListParams<L>) =>
      queryOptions({
        queryKey: keys.list(table, params, "all"),
        queryFn: async ({ signal }): Promise<Output<L> & Page<RowOf<L>>> => {
          const items: RowOf<L>[] = [];
          let first: Output<L> | undefined;
          let cursor: string | undefined;
          do {
            const next = await page(params, cursor, signal);
            first ??= next;
            items.push(...next.items);
            cursor = next.next_cursor ?? undefined;
          } while (cursor);
          return { ...(first as Output<L>), items, next_cursor: null };
        },
      }),
    /** Page by page, each read when the reader reaches it; a counted list says its total on each. */
    infiniteListOptions: (params: ListParams<L>) =>
      infiniteQueryOptions({
        queryKey: keys.list(table, params, "pages"),
        queryFn: ({ pageParam, signal }) => page(params, pageParam, signal),
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last: Page<RowOf<L>>) => last.next_cursor ?? undefined,
      }),
  };
}
