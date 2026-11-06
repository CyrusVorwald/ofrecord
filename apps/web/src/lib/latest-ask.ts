import type { OperationName } from "@ofrecord/schemas/operations";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { apiFetch, type Input, type Output } from "./api";
import { uuidv7 } from "./ids";

/** What one ask came to: its answer or failure, and whether it is as new as the last applied. */
export type Asked<N extends OperationName> = { newest: boolean } & (
  | { answer: Output<N>; error?: undefined }
  | { answer?: undefined; error: unknown }
);

/**
 * Asks `operation` as a check does (docs/client/checks.md, Checks): each ask a write of its own
 * with a fresh idempotency key, never retried, sent through TanStack Query so the app's handlers
 * see it (a session found over says so). Asks may overlap; `ask` numbers each and settles with
 * whether its answer or failure is as new as the last applied, marking it applied, so an older
 * answer never replaces a newer one. TanStack's own per-call callbacks would drop every answer but
 * the last sent's, which the rule does not, so the count stays here. Never paused offline: the
 * callers send only online, and an ask is not a write the offline notice counts. `ask` is the same
 * function every render, so an effect may name it among what it depends on.
 */
export function useLatestAsk<N extends OperationName>(operation: N) {
  const [at] = useState(() => ({ sent: 0, applied: 0 }));
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (input: Input<N>) => apiFetch(operation, input, { idempotencyKey: uuidv7() }),
    retry: false,
    networkMode: "always",
    // An ask settled is read from its promise, so the cache lets it go at once rather than holding
    // its input five minutes for the offline notice's scans to pass over.
    gcTime: 0,
  });
  const ask = useCallback(
    async (input: Input<N>): Promise<Asked<N>> => {
      const n = ++at.sent;
      const newest = () => {
        if (n < at.applied) return false;
        at.applied = n;
        return true;
      };
      try {
        const answer = await mutateAsync(input);
        return { newest: newest(), answer };
      } catch (error) {
        return { newest: newest(), error };
      }
    },
    [at, mutateAsync],
  );
  /** Whether the last ask sent is still out. */
  return { ask, pending: isPending };
}
