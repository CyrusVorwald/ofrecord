import type { OperationName } from "@ofrecord/schemas/operations";
import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch, type Input, retryTransient } from "./api";
import { uuidv7 } from "./ids";

export function useWrite<N extends OperationName>(
  operation: N,
  options: {
    invalidates: QueryKey[];
    /** Writes that share a scope run one after another, so a later one never lands first. */
    scope?: string;
    /** A cache patch applied as the write is sent; the read that follows replaces it. */
    onMutate?: (input: Input<N>) => Promise<void>;
  },
) {
  const queryClient = useQueryClient();
  const { invalidates, scope, onMutate } = options;
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    mutationFn: ({ input, key }: { input: Input<N>; key: string }) =>
      apiFetch(operation, input, { idempotencyKey: key }),
    retry: retryTransient,
    ...(onMutate
      ? { onMutate: ({ input }: { input: Input<N>; key: string }) => onMutate(input) }
      : {}),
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
