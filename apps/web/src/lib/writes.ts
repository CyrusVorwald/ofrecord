import type { OperationName } from "@ofrecord/schemas/operations";
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { apiFetch, type Input, type Output, retryTransient } from "./api";
import type { Page } from "./collections";
import { uuidv7 } from "./ids";
import { say } from "./toasts";

interface WriteOptions<N extends OperationName, T> {
  invalidates: QueryKey[];
  /** Writes that share a scope run one after another, so a later one never lands first. */
  scope?: string;
  /** A patch to a list's rows applied as the write is sent; the read that follows replaces it. */
  patch?: { queryKey: QueryKey; items: (rows: T[], input: Input<N>) => T[] };
  /**
   * Runs once the server answers, even after the control that sent it has gone, with the patched
   * list's rows as they were before the write.
   */
  onSuccess?: (output: Output<N>, input: Input<N>, before: T[] | undefined) => void;
}

export function useWrite<N extends OperationName, T = never>(
  operation: N,
  options: WriteOptions<N, T>,
) {
  const queryClient = useQueryClient();
  const { invalidates, scope, patch, onSuccess } = options;
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    mutationFn: ({ input, key }: { input: Input<N>; key: string }) =>
      apiFetch(operation, input, { idempotencyKey: key }),
    retry: retryTransient,
    onMutate: async ({ input }: { input: Input<N>; key: string }) => {
      if (!patch) return { before: undefined };
      const { queryKey, items } = patch;
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<Page<T>>(queryKey)?.items;
      queryClient.setQueryData<Page<T>>(
        queryKey,
        (page) => page && { ...page, items: items(page.items, input) },
      );
      return { before };
    },
    onSuccess: (output, { input }, context) => onSuccess?.(output, input, context?.before),
    onSettled: () => invalidate(queryClient, invalidates),
  });
  return {
    ...mutation,
    mutate: (input: Input<N>, callbacks?: Parameters<typeof mutation.mutate>[1]) =>
      mutation.mutate({ input, key: uuidv7() }, callbacks),
    mutateAsync: (input: Input<N>) => mutation.mutateAsync({ input, key: uuidv7() }),
  };
}

const invalidate = (queryClient: QueryClient, keys: QueryKey[]) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

/**
 * Sends a soft write from no component, as an undo does once its control has gone: retried as a
 * write is, waiting for a connection, then `invalidates` read again before it resolves.
 */
async function sendWrite<N extends OperationName>(
  queryClient: QueryClient,
  operation: N,
  input: Input<N>,
  invalidates: QueryKey[],
  key: string = uuidv7(),
): Promise<Output<N>> {
  const mutation = queryClient.getMutationCache().build(queryClient, {
    mutationFn: () => apiFetch(operation, input, { idempotencyKey: key }),
    retry: retryTransient,
  });
  try {
    return await mutation.execute(undefined);
  } finally {
    await invalidate(queryClient, invalidates);
  }
}

/** A soft write an undo sends: its operation and input, read again as the write it undoes. */
type Send = <M extends OperationName>(operation: M, input: Input<M>) => Promise<Output<M>>;

/** What a toast says once a write is applied, and how to undo it, when it can be. */
export interface Undo {
  title: string;
  revert?: ((send: Send) => unknown) | undefined;
}

/**
 * Sends `revert` as an undo: a refusal is said where the Undo was pressed, the toast, as Linear
 * says one, since the control that made the change may be gone.
 */
const runUndo = (revert: () => unknown) => async () => {
  try {
    await revert();
  } catch (error) {
    say(error instanceof Error ? error.message : "The change could not be undone.");
  }
};

/**
 * A soft write that, once applied, says so in a toast with Undo (Linear, Gmail): `undo` names what
 * it says and the write that reverts it, from the write, its answer, and the patched list's rows
 * as they were before it, or nothing for no toast. A new soft write opts in here.
 */
export function useUndoableWrite<N extends OperationName, T = never>(
  operation: N,
  options: Omit<WriteOptions<N, T>, "onSuccess"> & {
    undo: (input: Input<N>, output: Output<N>, before: T[] | undefined) => Undo | undefined;
  },
) {
  const queryClient = useQueryClient();
  const { undo, ...rest } = options;
  const send: Send = (next, input) => sendWrite(queryClient, next, input, rest.invalidates);
  return useWrite(operation, {
    ...rest,
    onSuccess: (output, input, before) => {
      const toast = undo(input, output, before);
      const revert = toast?.revert;
      if (toast) say(toast.title, revert ? { undo: runUndo(() => revert(send)) } : {});
    },
  });
}

// Held writes: sent only once their toast closes, as Gmail's Undo send holds a message, so Undo
// sends nothing at all. The page unloading sends every write still held.

/** Where a held write stands: held under its toast, being sent, or refused. */
export type Held = { state: "held" | "sending" } | { state: "failed"; error: Error };

let held: ReadonlyMap<string, Held> = new Map();
const heldListeners = new Set<() => void>();
/** What each write still held sends as the page unloads. */
const unloading = new Map<string, () => void>();

function setHeld(key: string, state: Held | undefined) {
  const next = new Map(held);
  if (state) next.set(key, state);
  else next.delete(key);
  held = next;
  for (const listener of heldListeners) listener();
}

const subscribeHeld = (listener: () => void) => {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
};

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const flush of unloading.values()) flush();
    unloading.clear();
  });
}

/**
 * A soft write held for the toast's five seconds before it is sent (`hold`), what it changes shown
 * at once by the caller from `stateOf`. Undo drops it unsent; the toast closing any other way sends
 * it, and the page unloading sends it at once. A refusal shows by the row as `failed`.
 */
export function useHeldWrite<N extends OperationName>(
  operation: N,
  options: { invalidates: QueryKey[]; idOf: (input: Input<N>) => string; title: string },
) {
  const queryClient = useQueryClient();
  const states = useSyncExternalStore(
    subscribeHeld,
    () => held,
    () => held,
  );
  const { invalidates, idOf, title } = options;
  const keyOf = (id: string) => `${operation}:${id}`;
  const hold = (input: Input<N>) => {
    const key = keyOf(idOf(input));
    // One key for the send however it goes, so a page restored after an unload sends it once.
    const idempotencyKey = uuidv7();
    setHeld(key, { state: "held" });
    unloading.set(key, () => {
      // Nothing is left to show a refusal on.
      apiFetch(operation, input, { idempotencyKey, keepalive: true }).catch(() => undefined);
    });
    say(title, {
      undo: () => {
        unloading.delete(key);
        setHeld(key, undefined);
      },
      onClose: () => {
        unloading.delete(key);
        setHeld(key, { state: "sending" });
        sendWrite(queryClient, operation, input, invalidates, idempotencyKey).then(
          () => setHeld(key, undefined),
          (error: Error) => setHeld(key, { state: "failed", error }),
        );
      },
    });
  };
  return { hold, stateOf: (id: string) => states.get(keyOf(id)) };
}
