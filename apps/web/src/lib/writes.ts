import type { OperationName } from "@ofrecord/schemas/operations";
import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, type Input, retryTransient } from "./api";
import type { Page } from "./collections";
import { uuidv7 } from "./ids";

export function useWrite<N extends OperationName, T = never>(
  operation: N,
  options: {
    invalidates: QueryKey[];
    /** Writes that share a scope run one after another, so a later one never lands first. */
    scope?: string;
    /** A patch to a list's rows applied as the write is sent; the read that follows replaces it. */
    patch?: { queryKey: QueryKey; items: (rows: T[], input: Input<N>) => T[] };
  },
) {
  const queryClient = useQueryClient();
  const { invalidates, scope, patch } = options;
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    mutationFn: ({ input, key }: { input: Input<N>; key: string }) =>
      apiFetch(operation, input, { idempotencyKey: key }),
    retry: retryTransient,
    ...(patch && {
      onMutate: async ({ input }: { input: Input<N>; key: string }) => {
        const { queryKey, items } = patch;
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData<Page<T>>(
          queryKey,
          (page) => page && { ...page, items: items(page.items, input) },
        );
      },
    }),
    onSettled: () =>
      Promise.all(invalidates.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  return {
    ...mutation,
    mutate: (input: Input<N>, callbacks?: Parameters<typeof mutation.mutate>[1]) =>
      mutation.mutate({ input, key: uuidv7() }, callbacks),
    mutateAsync: (input: Input<N>) => mutation.mutateAsync({ input, key: uuidv7() }),
  };
}
