import type { QueryClient } from "@tanstack/react-query";

/**
 * A collection is one keyed set of rows from a per-table endpoint. The UI reads lists and rows only
 * through this facade; in Phase 3 the same definitions back replicated collections. Rows carry
 * `id` (UUIDv7) and `version`.
 */
export interface Row {
  id: string;
  version: number;
}

export interface CollectionDefinition<T extends Row> {
  key: string;
  path: string;
  parse: (input: unknown) => T;
}

/** One page of a list endpoint. */
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export function defineCollection<T extends Row>(definition: CollectionDefinition<T>) {
  const listKey = (params: Record<string, string>) => [definition.key, "list", params] as const;
  const rowKey = (id: string) => [definition.key, "row", id] as const;

  return {
    ...definition,
    listKey,
    rowKey,
    listOptions: (params: Record<string, string> = {}) => ({
      queryKey: listKey(params),
      queryFn: async (): Promise<Page<T>> => {
        const search = new URLSearchParams(params).toString();
        const response = await fetch(`${definition.path}${search ? `?${search}` : ""}`);
        if (!response.ok) throw new Error(`Failed to load ${definition.key}`);
        const page = (await response.json()) as { items: unknown[]; next_cursor: string | null };
        return { items: page.items.map(definition.parse), next_cursor: page.next_cursor };
      },
    }),
    rowOptions: (id: string) => ({
      queryKey: rowKey(id),
      queryFn: async (): Promise<T> => {
        const response = await fetch(`${definition.path}/${id}`);
        if (!response.ok) throw new Error(`Failed to load ${definition.key} ${id}`);
        return definition.parse(await response.json());
      },
    }),
    /** Apply a server-confirmed row to the row cache and to every loaded list that contains it. */
    upsert: (queryClient: QueryClient, row: T) => {
      queryClient.setQueryData(rowKey(row.id), row);
      queryClient.setQueriesData<Page<T>>({ queryKey: [definition.key, "list"] }, (page) =>
        page ? { ...page, items: page.items.map((r) => (r.id === row.id ? row : r)) } : page,
      );
    },
    invalidate: (queryClient: QueryClient) =>
      queryClient.invalidateQueries({ queryKey: [definition.key] }),
  };
}
