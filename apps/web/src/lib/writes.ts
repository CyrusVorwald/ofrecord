import type { Issue } from "@ofrecord/schemas";
import type { OperationName } from "@ofrecord/schemas/operations";
import { createTransaction, type Transaction } from "@tanstack/react-db";
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { ApiError, apiFetch, type Input, type Output, refuseInvalid, retryTransient } from "./api";
import { useAnswer } from "./form-answer";
import { uuidv7 } from "./ids";
import { type Key, keys } from "./keys";
import { replicaOf } from "./replica";
import { type DataOf, scopeOf } from "./store";
import { ECHO_MS } from "./sync";
import { say, unsay } from "./toasts";

// A soft write (docs/client-architecture.md, Write paths): for a replicated model, applied in the
// store before the server answers, and undone there if the server refuses it.

/**
 * The models a soft write changes in the store before the server answers (ADR 0003): a case's row
 * for the reader's own marks on it, following and unread, which a list's bulk act paints (RL-2).
 */
type SoftModel = "comment" | "view" | "inbox" | "case";

/** The changes a soft write makes in the store as it is sent. */
export interface StoreEdits<M extends SoftModel> {
  insert: (data: DataOf<M>) => void;
  update: (id: string, change: (data: DataOf<M>) => DataOf<M>) => void;
  remove: (id: string) => void;
}

/** A soft write's change in the store, for a replicated model, typed by that model. */
export type StoreEdit<I> = {
  [M in SoftModel]: { model: M; edit: (edits: StoreEdits<M>, input: I) => void };
}[SoftModel];

/**
 * Makes a write's store edits, whichever model it names, in one transaction that ends when the
 * answer's `settle` says: resolved, the server's rows stand; rejected, the edits roll back.
 */
export const applyEdit = <I>(queryClient: QueryClient, store: StoreEdit<I>, input: I) =>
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
            (draft as { data: unknown }).data = change(held.data as DataOf<M>);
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
  options: { idempotencyKey: string; echo: boolean; problems?: readonly Issue[] | undefined },
): Promise<{ output: Output<N>; echoed: boolean }> {
  let syncId: string | undefined;
  const output = await apiFetch(operation, input, {
    idempotencyKey: options.idempotencyKey,
    onSyncId: (id) => (syncId = id),
    ...(options.problems?.length ? { problems: options.problems } : {}),
  });
  const echoed =
    options.echo &&
    syncId !== undefined &&
    (await replicaOf(queryClient).sync.settle(syncId, ECHO_MS));
  return { output, echoed };
}

/** One send of a write: its input, its key, and the problems the form's own check found in it. */
interface Sent<I> {
  input: I;
  key: string;
  problems?: readonly Issue[];
}

/**
 * The scopes of the reader's soft writes to one row or one toggle of theirs (sweep web A-2, runtime
 * R1-10): writes in one scope run one after another, an Undo included, so they land in the order
 * the reader made them and a later one never lands first.
 */
export const scopes = {
  /** The reader's display, reading and remembered filter of one list, all one preference row. */
  viewPreference: (projectId: string, key: string) => `view-preference:${projectId}:${key}`,
  /** Whether the reader follows a case. */
  follow: (caseId: string) => `follow:${caseId}`,
  /** The reader's notification preferences. */
  notificationPreferences: () => "notification-preferences",
};

interface WriteOptions<N extends OperationName> {
  invalidates: Key[];
  /** Writes that share a scope run one after another, so a later one never lands first. */
  scope?: string;
  /**
   * The change in the store, for a replicated model: it shows wherever the rows show, and is kept
   * once the store has the server's own change (settle on echo); refused, it is rolled back.
   */
  store?: StoreEdit<Input<N>>;
  /**
   * Lists the store keeps current, read again only when the write's own change did not reach the
   * store in time (settle on echo), as a take moves its row to a new assignment.
   */
  unechoed?: Key[];
  /**
   * Runs once the server answers, even after the control that sent it has gone, with what the
   * write changed as it was sent.
   */
  onSuccess?: (output: Output<N>, input: Input<N>, context: Applied) => void;
  /**
   * The input as it is sent, from the input as it was made: run once, when the write's scope lets
   * it go, so the writes before it in the scope have settled (runtime R1-16). Kept for every try
   * after, since a try under the same key must send the same body.
   */
  resolve?: (input: Input<N>, queryClient: QueryClient) => Input<N>;
}

export function useWrite<N extends OperationName>(operation: N, options: WriteOptions<N>) {
  const queryClient = useQueryClient();
  const { invalidates, scope, store, unechoed, onSuccess, resolve } = options;
  // The writes, by key, whose own change reached the store before they settled.
  const echoes = useRef(new Set<string>());
  // Each write's input as first sent, which a retry sends again.
  const resolved = useRef(new WeakMap<Sent<Input<N>>, Input<N>>());
  const shown = useShown();
  const mutation = useMutation({
    ...(scope ? { scope: { id: scope } } : {}),
    // A write the store does not paint first waits for the server, as a setting that changes who
    // may act does (FB-2): sent offline, it fails at once with why, as a command does, rather than
    // queueing to go later with its control long gone (final review C24). A painted one may queue.
    ...(store ? {} : { networkMode: "always" as const }),
    mutationFn: async (sent: Sent<Input<N>>): Promise<Output<N>> => {
      const { key, problems } = sent;
      let input = resolved.current.get(sent);
      if (input === undefined) {
        input = resolve ? resolve(sent.input, queryClient) : sent.input;
        resolved.current.set(sent, input);
      }
      const { output, echoed } = await sendEchoed(queryClient, operation, input, {
        idempotencyKey: key,
        echo: store !== undefined || unechoed !== undefined,
        problems,
      });
      if (echoed) echoes.current.add(key);
      return output;
    },
    retry: retryTransient,
    // A request its contract refuses is refused before it is painted (owner, 24 October).
    onMutate: async ({ input, problems }: Sent<Input<N>>): Promise<Applied> => {
      if (!store) return unapplied();
      await refuseInvalid(operation, input, problems);
      return applyEdit(queryClient, store, input);
    },
    onSuccess: (output, { input }, context) => {
      if (context) onSuccess?.(output, input, context);
    },
    // Never rolled back in silence (Linear dropped a refused change with no word): once the control
    // that sent it has gone, as after a write sent from the paused queue on reconnecting, the
    // server's sentence is said in a toast, since there is nowhere else to say it.
    onError: (error) => {
      if (!shown.current) say(refusedSentence(error));
      // A permission refused may be one an administrator took away since the session was read,
      // such as export (review N13): the session is read again, so the control goes too.
      if (error instanceof ApiError && error.code === "not_permitted")
        void queryClient.invalidateQueries({ queryKey: keys.session() });
    },
    onSettled: async (_output, error, { key }, applied) => {
      const echoed = echoes.current.delete(key);
      await invalidate(queryClient, echoed ? invalidates : [...invalidates, ...(unechoed ?? [])]);
      if (error) applied?.settle?.reject(error);
      else applied?.settle?.resolve();
    },
  });
  // A refusal the browser made, with what the server's dry run found merged in (owner, 24 October).
  const error = useAnswer(mutation.error);
  return {
    ...mutation,
    error,
    /**
     * Sends the write; `key` names it to the server, a fresh one unless the caller holds one for a
     * form's round, so a second press or a retry of the same round is the same write (review S5).
     */
    mutate: (
      input: Input<N>,
      callbacks?: Parameters<typeof mutation.mutate>[1],
      key: string = uuidv7(),
      /** What the form's own check found in `input`, refused with its contract's (owner, 24 October). */
      problems?: readonly Issue[],
    ) => mutation.mutate({ input, key, ...(problems ? { problems } : {}) }, callbacks),
    /** Sends `input`, under `key` when a form keeps one for its round (`useRoundKey`). */
    mutateAsync: (input: Input<N>, key: string = uuidv7()) => mutation.mutateAsync({ input, key }),
  };
}

/**
 * One idempotency key for a form's round: the key a send uses until the server answers, so a press
 * repeated while the answer is lost (a dropped connection) replays the first send rather than
 * making a second. An answer, a success or a refusal, ends the round, and the next press is new.
 */
export function useRoundKey() {
  const key = useRef(uuidv7());
  return {
    /** Sends under the round's key, ending the round once the server answers. */
    send: async <T>(send: (key: string) => Promise<T>): Promise<T> => {
      try {
        const answer = await send(key.current);
        key.current = uuidv7();
        return answer;
      } catch (error) {
        if (error instanceof ApiError) key.current = uuidv7();
        throw error;
      }
    },
  };
}

/** Whether the component that sent a write is still shown, read when the write settles. */
export function useShown() {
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
export const refusedSentence = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "A change could not be saved.";

const invalidate = (queryClient: QueryClient, keys: QueryKey[]) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

/** Where a write sent from no component reads again once answered, and the scope it waits in. */
type Reads<N extends OperationName> = Pick<WriteOptions<N>, "invalidates" | "unechoed" | "scope">;

/**
 * Sends a soft write from no component, as an undo does once its control has gone: retried as a
 * write is, waiting for a connection, until its own change reaches the store (settle on echo), so
 * a View made again is there to open; then `invalidates` read again before it resolves, and
 * `unechoed` too when the change did not arrive in time. With a `scope`, it waits for the writes
 * before it in that scope, as `useWrite`'s do.
 */
export async function sendWrite<N extends OperationName>(
  queryClient: QueryClient,
  operation: N,
  input: Input<N>,
  reads: Reads<N>,
  key: string = uuidv7(),
): Promise<Output<N>> {
  let echoed = false;
  const mutation = queryClient.getMutationCache().build(queryClient, {
    ...(reads.scope ? { scope: { id: reads.scope } } : {}),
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
export type Send = <M extends OperationName>(operation: M, input: Input<M>) => Promise<Output<M>>;

/** What a toast says once a write is applied, and how to undo it, when it can be. */
export interface Undo {
  title: string;
  /**
   * Sends the undo. It answers `false` when it put back only part of the change and said so itself,
   * so no "Undone:" toast claims the whole of it.
   */
  revert?: ((send: Send) => unknown) | undefined;
  /** The row the change was made to, whose toast closes, Undo and all, once it is deleted elsewhere. */
  subject?: { model: SoftModel; id: string } | undefined;
  /** For a write whose effect the server holds: the toast's hard limit (`say`'s `deadline`). */
  deadline?: number | undefined;
  /** What the toast is about, which the next toast about it replaces (`say`'s `key`). */
  key?: string | undefined;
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
 * says one, since the control that made the change may be gone, and answers `false`, as it does
 * for a revert that answered `false` once it said what it left.
 */
const runUndo = (revert: () => unknown) => async () => {
  try {
    return (await revert()) !== false;
  } catch (error) {
    say(error instanceof Error ? error.message : "The change could not be undone.");
    return false;
  }
};

/** What a toast said as its write is sent offers: its title, and the undo once the answer is in. */
export interface UndoAtOnce<N extends OperationName> {
  title: string;
  revert: (send: Send, output: Output<N>) => unknown;
  /** Ms within which Undo closes however long a pause held it, for an effect the server holds. */
  deadline?: number;
  /** What the toast is about, which the next toast about it replaces (`say`'s `key`). */
  key?: string;
}

/**
 * A soft write that, once applied, says so in a toast with Undo (Linear, Gmail): `undo` names what
 * it says and the write that reverts it, from the write, its answer, and what it changed as it was
 * sent (the store's rows before it), or nothing for no toast. A new soft write opts in here.
 * `sendSaying` says its toast as the write is sent instead, as Linear's Done says "Notification
 * deleted · Undo" at once: an Undo, or Z, pressed before the answer waits for it and reverts, so it
 * still cancels the change; a refusal closes the toast as the store puts the row back.
 */
export function useUndoableWrite<N extends OperationName>(
  operation: N,
  options: Omit<WriteOptions<N>, "onSuccess"> & {
    undo?: (input: Input<N>, output: Output<N>, context: Applied) => Undo | undefined;
  },
) {
  const queryClient = useQueryClient();
  const { undo, ...rest } = options;
  // An undo reads again what its write does, in its write's scope, so it lands in order.
  const send: Send = (next, input) => sendWrite(queryClient, next, input, rest);
  const write = useWrite(operation, {
    ...rest,
    onSuccess: (output, input, context) => {
      const toast = undo?.(input, output, context);
      if (!toast) return;
      const { revert, subject, deadline, key } = toast;
      say(toast.title, {
        ...(revert ? { undo: runUndo(() => revert(send)) } : {}),
        ...(subject ? { until: watchSubject(queryClient, subject) } : {}),
        ...(deadline !== undefined ? { deadline } : {}),
        ...(key !== undefined ? { key } : {}),
      });
    },
  });
  const sendSaying = (input: Input<N>, toast: UndoAtOnce<N>) => {
    const answered = write.mutateAsync(input);
    const id = say(toast.title, {
      undo: async () => {
        // Refused, the store already put the row back, and the refusal is not the undo's to say.
        const output = await answered.then(
          (out) => ({ out }),
          () => undefined,
        );
        if (!output) return false;
        return runUndo(() => toast.revert(send, output.out))();
      },
      ...(toast.deadline !== undefined ? { deadline: toast.deadline } : {}),
      ...(toast.key !== undefined ? { key: toast.key } : {}),
    });
    answered.catch(() => unsay(id));
    // The answer, for a caller that says a refusal where it was made.
    return answered;
  };
  return { ...write, sendSaying };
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
 * A soft write held for the toast's eight seconds before it is sent (`hold`), for one that tells
 * no one (a comment's delete or resolve; one that does is held on the server, `UNDO_HOLD_MS`). What it changes shows
 * at once: in the store, by `store`, in one transaction that Undo rolls back and the send settles
 * once the store has the server's own change, or rolls back when refused; and by the caller from
 * `stateOf`. Undo drops it unsent; the toast closing any other way sends it, and the page hiding
 * sends it at once and closes its toast. A refusal shows by the row as `failed`.
 */
export function useHeldWrite<N extends OperationName>(
  operation: N,
  options: {
    invalidates: Key[];
    idOf: (input: Input<N>) => string;
    store?: StoreEdit<Input<N>>;
  },
) {
  const queryClient = useQueryClient();
  const states = useSyncExternalStore(
    subscribeHeld,
    () => held,
    () => held,
  );
  const { invalidates, idOf, store } = options;
  const keyOf = (id: string) => `${operation}:${id}`;
  /**
   * Holds `input` under a toast saying `title`, which names what it changes; `onUndo` puts back
   * what the caller changed beside the store, as a page left for the change.
   */
  const hold = (
    input: Input<N>,
    title: string,
    onUndo?: () => void,
    /** Hears a refusal once the toast has closed, for a caller whose row may be gone by then. */
    onFail?: (error: Error) => void,
  ) => {
    const key = keyOf(idOf(input));
    // One key for the send however it goes, so a page restored after an unload sends it once.
    const idempotencyKey = uuidv7();
    const applied = store ? applyEdit(queryClient, store, input) : unapplied();
    setHeld(key, { state: "held" });
    // Sent as the page hides: its toast closes with it, so a page the browser restores from its
    // back/forward cache offers no Undo for a write already sent (final review C19).
    let flushed = false;
    /** How the send ends, however it was sent: settled, or refused and shown by the row. */
    const sent = (onRefused?: (error: Error) => void) => ({
      done: () => {
        setHeld(key, undefined);
        applied.settle?.resolve();
      },
      refused: (error: Error) => {
        setHeld(key, { state: "failed", error });
        applied.settle?.reject(error);
        onRefused?.(error);
      },
    });
    unloading.set(key, () => {
      flushed = true;
      setHeld(key, { state: "sending" });
      unsay(toastId);
      const end = sent();
      apiFetch(operation, input, { idempotencyKey, keepalive: true }).then(end.done, end.refused);
    });
    const toastId = say(title, {
      undo: () => {
        unloading.delete(key);
        setHeld(key, undefined);
        applied.settle?.reject(new Error("Undone"));
        onUndo?.();
      },
      onClose: () => {
        unloading.delete(key);
        if (flushed) return;
        setHeld(key, { state: "sending" });
        const end = sent(onFail);
        sendWrite(queryClient, operation, input, { invalidates }, idempotencyKey).then(
          end.done,
          end.refused,
        );
      },
    });
  };
  return { hold, stateOf: (id: string) => states.get(keyOf(id)) };
}
