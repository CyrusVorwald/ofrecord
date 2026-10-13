import type { OperationName } from "@ofrecord/schemas/operations";
import { createTransaction, type Transaction } from "@tanstack/react-db";
import {
  hashKey,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { apiFetch, type Input, type Output, retryTransient } from "./api";
import type { Page } from "./collections";
import { uuidv7 } from "./ids";
import { replicaOf } from "./replica";
import { type DataOf, scopeOf } from "./store";
import { ECHO_MS } from "./sync";
import { say } from "./toasts";

// A soft write (docs/client-architecture.md, Write paths): applied before the server answers, in the
// cache and, for a replicated model, in the store, and undone there if the server refuses it.

/** The models a soft write changes in the store before the server answers (ADR 0003). */
type SoftModel = "comment" | "view" | "inbox";

/** The changes a soft write makes in the store as it is sent. */
export interface StoreEdits<M extends SoftModel> {
  insert: (data: DataOf<M>) => void;
  update: (id: string, change: (data: DataOf<M>) => DataOf<M>) => void;
  remove: (id: string) => void;
}

/** A soft write's change in the store, for a replicated model, typed by that model. */
type StoreEdit<I> = {
  [M in SoftModel]: { model: M; edit: (edits: StoreEdits<M>, input: I) => void };
}[SoftModel];

/** Makes a write's store edits, whichever model it names. */
const applyEdit = <I>(queryClient: QueryClient, store: StoreEdit<I>, input: I) =>
  editStore(
    queryClient,
    store.model as SoftModel,
    store.edit as (edits: StoreEdits<SoftModel>, input: I) => void,
    input,
  );

/**
 * What a write did as it was sent, given to its callbacks as their context: the store's rows it
 * changed as they were before (null for one it made), for an undo to put back.
 */
export interface Applied {
  before: Map<string, unknown>;
  transaction: Transaction | undefined;
  settle: { resolve: () => void; reject: (error: unknown) => void } | undefined;
}

const unapplied = (): Applied => ({
  before: new Map(),
  transaction: undefined,
  settle: undefined,
});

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

/**
 * Sends a write and answers whether its own change reached the store before `ECHO_MS` (settle on
 * echo), so its lists need not be read again.
 */
async function sendEchoed<N extends OperationName>(
  queryClient: QueryClient,
  operation: N,
  input: Input<N>,
  options: { idempotencyKey: string; echo: boolean },
): Promise<{ output: Output<N>; echoed: boolean }> {
  let syncId: string | undefined;
  const output = await apiFetch(operation, input, {
    idempotencyKey: options.idempotencyKey,
    onSyncId: (id) => (syncId = id),
  });
  const echoed =
    options.echo &&
    syncId !== undefined &&
    (await replicaOf(queryClient).sync.settle(syncId, ECHO_MS));
  return { output, echoed };
}

interface WriteOptions<N extends OperationName, T> {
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
  store?: StoreEdit<Input<N>>;
  /**
   * Lists the store keeps current, read again only when the write's own change did not reach the
   * store in time (settle on echo), as a take moves its row to a new assignment.
   */
  unechoed?: QueryKey[];
  /**
   * Runs once the server answers, even after the control that sent it has gone, with what the
   * write changed as it was sent.
   */
  onSuccess?: (output: Output<N>, input: Input<N>, context: WriteContext<T>) => void;
}

/** What a write changed as it was sent: the store's rows before it, and the patched list's rows. */
export interface WriteContext<T> extends Applied {
  rows: T[] | undefined;
}

export function useWrite<N extends OperationName, T = never>(
  operation: N,
  options: WriteOptions<N, T>,
) {
  const queryClient = useQueryClient();
  const { invalidates, scope, patch, store, unechoed, onSuccess } = options;
  // The writes, by key, whose own change reached the store before they settled.
  const echoes = useRef(new Set<string>());
  const shown = useShown();
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    mutationFn: async ({ input, key }: { input: Input<N>; key: string }): Promise<Output<N>> => {
      const { output, echoed } = await sendEchoed(queryClient, operation, input, {
        idempotencyKey: key,
        echo: store !== undefined || unechoed !== undefined,
      });
      if (echoed) echoes.current.add(key);
      return output;
    },
    retry: retryTransient,
    onMutate: async ({ input }: { input: Input<N>; key: string }): Promise<WriteContext<T>> => {
      let rows: T[] | undefined;
      if (patch) {
        const { queryKey, items } = patch;
        await queryClient.cancelQueries({ queryKey });
        rows = queryClient.getQueryData<Page<T>>(queryKey)?.items;
        queryClient.setQueryData<Page<T>>(
          queryKey,
          (page) => page && { ...page, items: items(page.items, input) },
        );
      }
      const applied = store ? applyEdit(queryClient, store, input) : unapplied();
      return { ...applied, rows };
    },
    onSuccess: (output, { input }, context) => {
      if (context) onSuccess?.(output, input, context);
    },
    // Never rolled back in silence (Linear dropped a refused change with no word): once the control
    // that sent it has gone, as after a write sent from the paused queue on reconnecting, the
    // server's sentence is said in a toast, since there is nowhere else to say it.
    onError: (error) => {
      if (!shown.current) say(refusedSentence(error));
    },
    onSettled: async (_output, error, { key }, applied) => {
      const echoed = echoes.current.delete(key);
      // Once echoed, the store holds the server's rows; the patched list takes them, unread.
      const kept = echoed && patch ? hashKey(patch.queryKey) : undefined;
      if (kept && patch) takeStored(queryClient, patch.queryKey, store?.model);
      const reads = echoed ? invalidates : [...invalidates, ...(unechoed ?? [])];
      await invalidate(
        queryClient,
        reads.filter((queryKey) => hashKey(queryKey) !== kept),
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

/** Whether the component that sent a write is still shown, read when the write settles. */
function useShown() {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
}

/** What a refused write says once its control has gone: the server's sentence, else a plain one. */
const refusedSentence = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "A change could not be saved.";

const invalidate = (queryClient: QueryClient, keys: QueryKey[]) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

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

/** Where a write sent from no component reads again once answered. */
interface Reads {
  invalidates: QueryKey[];
  unechoed?: QueryKey[] | undefined;
}

/**
 * Sends a soft write from no component, as an undo does once its control has gone: retried as a
 * write is, waiting for a connection, until its own change reaches the store (settle on echo), so
 * a View made again is there to open; then `invalidates` read again before it resolves, and
 * `unechoed` too when the change did not arrive in time.
 */
async function sendWrite<N extends OperationName>(
  queryClient: QueryClient,
  operation: N,
  input: Input<N>,
  reads: Reads,
  key: string = uuidv7(),
): Promise<Output<N>> {
  let echoed = false;
  const mutation = queryClient.getMutationCache().build(queryClient, {
    mutationFn: async () => {
      const sent = await sendEchoed(queryClient, operation, input, {
        idempotencyKey: key,
        echo: true,
      });
      echoed = sent.echoed;
      return sent.output;
    },
    retry: retryTransient,
  });
  try {
    return await mutation.execute(undefined);
  } finally {
    await invalidate(queryClient, [
      ...reads.invalidates,
      ...(echoed ? [] : (reads.unechoed ?? [])),
    ]);
  }
}

/** A soft write an undo sends: its operation and input, read again as the write it undoes. */
type Send = <M extends OperationName>(operation: M, input: Input<M>) => Promise<Output<M>>;

/** What a toast says once a write is applied, and how to undo it, when it can be. */
export interface Undo {
  title: string;
  revert?: ((send: Send) => unknown) | undefined;
  /** The row the change was made to, whose toast closes, Undo and all, once it is deleted elsewhere. */
  subject?: { model: SoftModel; id: string } | undefined;
}

/** Calls `gone` once the store no longer holds `subject`'s row, or holds it emptied by the delta. */
const watchSubject =
  (queryClient: QueryClient, subject: NonNullable<Undo["subject"]>) => (gone: () => void) => {
    const { store } = replicaOf(queryClient);
    const subscription = store.collections[subject.model].subscribeChanges(() => {
      if (!store.get(subject.model, subject.id)?.data) gone();
    });
    return () => subscription.unsubscribe();
  };

/**
 * Sends `revert` as an undo: a refusal is said where the Undo was pressed, the toast, as Linear
 * says one, since the control that made the change may be gone, and answers `false`.
 */
const runUndo = (revert: () => unknown) => async () => {
  try {
    await revert();
    return true;
  } catch (error) {
    say(error instanceof Error ? error.message : "The change could not be undone.");
    return false;
  }
};

/**
 * A soft write that, once applied, says so in a toast with Undo (Linear, Gmail): `undo` names what
 * it says and the write that reverts it, from the write, its answer, and what it changed as it was
 * sent (the store's rows before it, and the patched list's), or nothing for no toast. A new soft
 * write opts in here.
 */
export function useUndoableWrite<N extends OperationName, T = never>(
  operation: N,
  options: Omit<WriteOptions<N, T>, "onSuccess"> & {
    undo: (input: Input<N>, output: Output<N>, context: WriteContext<T>) => Undo | undefined;
  },
) {
  const queryClient = useQueryClient();
  const { undo, ...rest } = options;
  const send: Send = (next, input) =>
    sendWrite(queryClient, next, input, { invalidates: rest.invalidates, unechoed: rest.unechoed });
  return useWrite(operation, {
    ...rest,
    onSuccess: (output, input, context) => {
      const toast = undo(input, output, context);
      if (!toast) return;
      const { revert, subject } = toast;
      say(toast.title, {
        ...(revert ? { undo: runUndo(() => revert(send)) } : {}),
        ...(subject ? { until: watchSubject(queryClient, subject) } : {}),
      });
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

/** Whether a write is still held under its toast, which the page unloading would send. */
export const anyHeld = (): boolean => unloading.size > 0;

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
 * A soft write held for the toast's eight seconds before it is sent (`hold`). What it changes shows
 * at once: in the store, by `store`, in one transaction that Undo rolls back and the send settles
 * once the store has the server's own change, or rolls back when refused; and by the caller from
 * `stateOf`. Undo drops it unsent; the toast closing any other way sends it, and the page unloading
 * sends it at once. A refusal shows by the row as `failed`.
 */
export function useHeldWrite<N extends OperationName>(
  operation: N,
  options: {
    invalidates: QueryKey[];
    idOf: (input: Input<N>) => string;
    title: string;
    store?: StoreEdit<Input<N>>;
  },
) {
  const queryClient = useQueryClient();
  const states = useSyncExternalStore(
    subscribeHeld,
    () => held,
    () => held,
  );
  const { invalidates, idOf, title, store } = options;
  const keyOf = (id: string) => `${operation}:${id}`;
  const hold = (input: Input<N>) => {
    const key = keyOf(idOf(input));
    // One key for the send however it goes, so a page restored after an unload sends it once.
    const idempotencyKey = uuidv7();
    const applied = store ? applyEdit(queryClient, store, input) : unapplied();
    setHeld(key, { state: "held" });
    unloading.set(key, () => {
      // Nothing is left to show a refusal on.
      apiFetch(operation, input, { idempotencyKey, keepalive: true }).catch(() => undefined);
    });
    say(title, {
      undo: () => {
        unloading.delete(key);
        setHeld(key, undefined);
        applied.settle?.reject(new Error("Undone"));
      },
      onClose: () => {
        unloading.delete(key);
        setHeld(key, { state: "sending" });
        sendWrite(queryClient, operation, input, { invalidates }, idempotencyKey).then(
          () => {
            setHeld(key, undefined);
            applied.settle?.resolve();
          },
          (error: Error) => {
            setHeld(key, { state: "failed", error });
            applied.settle?.reject(error);
          },
        );
      },
    });
  };
  return { hold, stateOf: (id: string) => states.get(keyOf(id)) };
}
