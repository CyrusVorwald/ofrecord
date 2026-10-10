import type { OperationName } from "@ofrecord/schemas/operations";
import { createTransaction, type Transaction } from "@tanstack/react-db";
import {
  hashKey,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { apiFetch, type Input, type Output, retryTransient } from "./api";
import type { Page } from "./collections";
import { uuidv7 } from "./ids";
import { replicaOf } from "./replica";
import { type DataOf, scopeOf } from "./store";
import { ECHO_MS } from "./sync";

// A soft write (docs/client-architecture.md, Write paths): applied before the server answers, in the
// cache and, for a replicated model, in the store, and undone there if the server refuses it.

/** The models a soft write changes in the store before the server answers (ADR 0003). */
type SoftModel = "comment" | "view";

/** The changes a soft write makes in the store as it is sent. */
export interface StoreEdits<M extends SoftModel> {
  insert: (data: DataOf<M>) => void;
  update: (id: string, change: (data: DataOf<M>) => DataOf<M>) => void;
  remove: (id: string) => void;
}

/**
 * What a write did as it was sent, given to its callbacks as their context: the store's rows it
 * changed as they were before (null for one it made), for an undo to put back.
 */
export interface Applied {
  before: Map<string, unknown>;
  transaction: Transaction | undefined;
  settle: { resolve: () => void; reject: (error: unknown) => void } | undefined;
}

/** Makes the store's edits in one transaction, which ends when `settle` says the write did. */
function editStore<M extends SoftModel, I>(
  queryClient: QueryClient,
  model: M,
  edit: (edits: StoreEdits<M>, input: I) => void,
  input: I,
): Applied {
  const { store } = replicaOf(queryClient);
  const collection = store.collections[model];
  const before = new Map<string, unknown>();
  let settle: Applied["settle"];
  const done = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // A transaction that changed nothing never asks for it.
  done.catch(() => {});
  const transaction = createTransaction({ autoCommit: false, mutationFn: () => done });
  transaction.mutate(() =>
    edit(
      {
        insert: (data) => {
          before.set((data as { id: string }).id, null);
          collection.insert({
            id: (data as { id: string }).id,
            at: "0",
            scope: scopeOf(model, data),
            data,
          });
        },
        update: (id, change) => {
          const held = store.get(model, id);
          if (!held?.data) return;
          before.set(id, held.data);
          collection.update(id, (draft) => {
            draft.data = change(held.data as DataOf<M>);
          });
        },
        remove: (id) => {
          const held = store.get(model, id);
          if (!held?.data) return;
          before.set(id, held.data);
          collection.delete(id);
        },
      },
      input,
    ),
  );
  // Rejected by `settle` when the server refuses: the transaction rolls its edits back.
  transaction.commit().catch(() => {});
  transaction.isPersisted.promise.catch(() => {});
  return { before, transaction, settle };
}

export function useWrite<N extends OperationName, T = never>(
  operation: N,
  options: {
    invalidates: QueryKey[];
    /** Writes that share a scope run one after another, so a later one never lands first. */
    scope?: string;
    /** A patch to a list's rows applied as the write is sent; the read that follows replaces it. */
    patch?: { queryKey: QueryKey; items: (rows: T[], input: Input<N>) => T[] };
    /**
     * The same change in the store, for a replicated model: it shows wherever the rows show, and
     * is kept once the store has the server's own change (settle on echo), so the patched list
     * is not read again; refused, it is rolled back.
     */
    store?: {
      model: SoftModel;
      edit: (edits: StoreEdits<SoftModel>, input: Input<N>) => void;
    };
  },
) {
  const queryClient = useQueryClient();
  const { invalidates, scope, patch, store } = options;
  // The writes, by key, whose own change reached the store before they settled.
  const echoes = useRef(new Set<string>());
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    mutationFn: async ({ input, key }: { input: Input<N>; key: string }): Promise<Output<N>> => {
      let syncId: string | undefined;
      const output = await apiFetch(operation, input, {
        idempotencyKey: key,
        onSyncId: (id) => (syncId = id),
      });
      if (
        store &&
        syncId !== undefined &&
        (await replicaOf(queryClient).sync.settle(syncId, ECHO_MS))
      )
        echoes.current.add(key);
      return output;
    },
    retry: retryTransient,
    onMutate: async ({ input }: { input: Input<N>; key: string }): Promise<Applied> => {
      if (patch) {
        const { queryKey, items } = patch;
        await queryClient.cancelQueries({ queryKey });
        queryClient.setQueryData<Page<T>>(
          queryKey,
          (page) => page && { ...page, items: items(page.items, input) },
        );
      }
      return store
        ? editStore(queryClient, store.model, store.edit, input)
        : { before: new Map(), transaction: undefined, settle: undefined };
    },
    onSettled: async (_output, error, { key }, applied) => {
      // Once echoed, the store holds the server's rows; the patched list takes them, unread.
      const kept = echoes.current.delete(key) && patch ? hashKey(patch.queryKey) : undefined;
      if (kept && patch) takeStored(queryClient, patch.queryKey, store?.model);
      await Promise.all(
        invalidates
          .filter((queryKey) => hashKey(queryKey) !== kept)
          .map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      if (error) applied?.settle?.reject(error);
      else applied?.settle?.resolve();
    },
  });
  return {
    ...mutation,
    mutate: (input: Input<N>, callbacks?: Parameters<typeof mutation.mutate>[1]) =>
      mutation.mutate({ input, key: uuidv7() }, callbacks),
    mutateAsync: (input: Input<N>) => mutation.mutateAsync({ input, key: uuidv7() }),
  };
}

/** A patched list's rows replaced by the store's, which carry no marks. */
function takeStored(queryClient: QueryClient, queryKey: QueryKey, model: SoftModel | undefined) {
  if (!model) return;
  const { store } = replicaOf(queryClient);
  queryClient.setQueryData<Page<{ id: string }>>(
    queryKey,
    (page) =>
      page && {
        ...page,
        items: page.items.map((row) => (store.get(model, row.id)?.data as typeof row) ?? row),
      },
  );
}
