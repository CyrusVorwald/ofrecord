import type { OperationName } from "@ofrecord/schemas/operations";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { keys, staleTimeOf, type Table, tableFreshness } from "./keys";
import { hold } from "./replica";
import type { DataOf, Model } from "./store";
import { laterOrSame } from "./sync";

// One table's rows as the UI reads them (docs/client-architecture.md). A table the change feed
// replicates names its model, so each read also fills the client store, which keeps its rows
// current between reads (The client store).

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

type RowOf<L extends OperationName> = Output<L> extends Page<infer R> ? R : never;
/** A list's parameters: its input less the cursor, which the collection moves. */
type ListParams<L extends OperationName> = Omit<Input<L>, "cursor">;

/** A replicated table: its model, and for a list read whole, the scope its rows join it by. */
interface Replicated<L extends OperationName> {
  model: Model;
  scope?: (params: ListParams<L>) => string | null;
}

/**
 * Every page of a list read in turn into one, with what else the first page says, for a read a
 * screen needs whole that is not a replicated table's.
 */
export async function everyPage<L extends OperationName>(
  list: L,
  params: ListParams<L>,
  signal: AbortSignal,
): Promise<Output<L> & Page<RowOf<L>>> {
  const items: RowOf<L>[] = [];
  let first: Output<L> | undefined;
  let cursor: string | undefined;
  do {
    const next = (await apiFetch(list, { ...params, cursor } as Input<L>, {
      signal,
    })) as Output<L> & Page<RowOf<L>>;
    first ??= next;
    items.push(...next.items);
    cursor = next.next_cursor ?? undefined;
  } while (cursor);
  return { ...(first as Output<L> & object), items, next_cursor: null };
}

const earlier = (a: string | undefined, b: string) =>
  a === undefined || laterOrSame(a, b) ? b : a;

export function defineCollection<L extends OperationName>(
  table: Table,
  list: L,
  replicated?: Replicated<L>,
) {
  const page = (
    params: ListParams<L>,
    cursor: string | undefined,
    signal: AbortSignal,
    onSyncId?: (syncId: string) => void,
  ) =>
    apiFetch(list, { ...params, cursor } as Input<L>, {
      signal,
      ...(onSyncId ? { onSyncId } : {}),
    }) as Promise<Output<L> & Page<RowOf<L>>>;
  const rowsOf = (items: RowOf<L>[]) =>
    (items as { id: string }[]).map((data) => ({ id: data.id, data: data as DataOf<Model> }));
  const meta = (params: ListParams<L>) =>
    replicated && {
      meta: {
        stored: {
          model: replicated.model,
          params,
          scope: replicated.scope?.(params) ?? null,
        },
      },
    };
  return {
    /**
     * Every page, read in turn into one, with what else the first page says; for the small lists
     * a screen needs whole.
     */
    listOptions: (params: ListParams<L>) =>
      queryOptions({
        queryKey: keys.list(table, params, "all"),
        queryFn: async ({ signal, client, queryKey }): Promise<Output<L> & Page<RowOf<L>>> => {
          const items: RowOf<L>[] = [];
          let first: Output<L> | undefined;
          let cursor: string | undefined;
          // The whole list is as current as its earliest page.
          let at: string | undefined;
          do {
            const next = await page(params, cursor, signal, (id) => {
              at = earlier(at, id);
            });
            first ??= next;
            items.push(...next.items);
            cursor = next.next_cursor ?? undefined;
          } while (cursor);
          if (replicated)
            hold(client, queryKey, replicated.model, rowsOf(items), at, {
              scope: replicated.scope?.(params) ?? null,
            });
          return { ...(first as Output<L> & object), items, next_cursor: null };
        },
        ...meta(params),
        ...staleTimeOf(tableFreshness[table]),
      }),
    /** Page by page, each read when the reader reaches it; a counted list says its total on each. */
    infiniteListOptions: (params: ListParams<L>) =>
      infiniteQueryOptions({
        queryKey: keys.list(table, params, "pages"),
        queryFn: async ({ pageParam, signal, client, queryKey }) => {
          let at: string | undefined;
          const next = await page(params, pageParam, signal, (id) => {
            at = id;
          });
          // The first page starts the list afresh; a later one adds to it.
          if (replicated)
            hold(client, queryKey, replicated.model, rowsOf(next.items), at, {
              replace: pageParam === undefined,
              scope: replicated.scope?.(params) ?? null,
            });
          return next;
        },
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (last: Page<RowOf<L>>) => last.next_cursor ?? undefined,
        ...meta(params),
        ...staleTimeOf(tableFreshness[table]),
      }),
  };
}
