import type { QueryClient } from "@tanstack/react-query";

/**
 * Every list the UI reads goes through this facade. In Phase 1 a collection is a TanStack Query over a
 * per-table row endpoint. In Phase 3 the same facade is backed by a replicated collection; the UI does
 * not change. Rows carry `id` (UUIDv7) and `version`.
 */
export interface Row {
  id: string;
  version: number;
}

export interface CollectionDefinition<T extends Row> {
  key: string;
  path: string;
  parse: (input: unknown) => T[];
}

export function defineCollection<T extends Row>(definition: CollectionDefinition<T>) {
  return {
    ...definition,
    queryOptions: (params: Record<string, string> = {}) => ({
      queryKey: [definition.key, params] as const,
      queryFn: async (): Promise<T[]> => {
        const search = new URLSearchParams(params).toString();
        const response = await fetch(`${definition.path}${search ? `?${search}` : ""}`);
        if (!response.ok) throw new Error(`Failed to load ${definition.key}`);
        return definition.parse(await response.json());
      },
    }),
    invalidate: (queryClient: QueryClient) =>
      queryClient.invalidateQueries({ queryKey: [definition.key] }),
  };
}
