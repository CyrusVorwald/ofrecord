import type { Issue } from "@ofrecord/schemas";
import type { OperationName } from "@ofrecord/schemas/operations";
import { createTransaction, type Transaction } from "@tanstack/react-db";
import {
  hashKey,
  type QueryClient,
  type QueryKey,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  ApiError,
  apiFetch,
  type Input,
  isTransient,
  type Output,
  refuseInvalid,
  retryDelay,
  retryTransient,
} from "./api";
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
          const id = (data as { id: string }).id;
          // A row the store already holds, as the server's own after a send again of the same
          // request, is left as it is: the pending row would only stand in for it.
          if (collection.has(id)) return;
          before.set(id, null);
          collection.insert({
            id,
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
 * Sends a write and answers with the feed position its answer reflects, kept by `made`, the input
 * the write was made with, while it is still pending (`answeredAt`).
 */
async function sendAnswered<N extends OperationName>(
  operation: N,
  input: Input<N>,
  options: {
    idempotencyKey: string;
    made: object;
    problems?: readonly Issue[] | undefined;
  },
): Promise<{ output: Output<N>; syncId: string | undefined }> {
  let syncId: string | undefined;
  const output = await apiFetch(operation, input, {
    idempotencyKey: options.idempotencyKey,
    onSyncId: (id) => (syncId = id),
    ...(options.problems?.length ? { problems: options.problems } : {}),
  });
  if (syncId !== undefined) {
    answered.set(options.made, syncId);
    changed();
  }
  return { output, syncId };
}

/** Whether a write's own change, answered at `syncId`, reached the store before `ECHO_MS`. */
const echoOf = (queryClient: QueryClient, syncId: string | undefined): Promise<boolean> =>
  syncId === undefined
    ? Promise.resolve(false)
    : replicaOf(queryClient).sync.settle(syncId, ECHO_MS);

/**
 * The feed position each write's answer reflects, by the input it was made with (before any
 * `resolve`), from its answer on: a read at or after it holds the write (ADR 0011).
 */
const answered = new WeakMap<object, string>();

/** Where the server answered the write made with `input`, once it has; undefined before. */
export const answeredAt = (input: object): string | undefined => answered.get(input);

/**
 * The inputs of the writes answered whose echo and reads are still to come, by client and scope,
 * for a write whose scope lets the next go at its answer (`releaseOnAnswer`): shown while sent, as
 * a pending one.
 */
const settling = new WeakMap<QueryClient, Map<string, object[]>>();

/** `queryClient`'s settling writes by scope: a reader's own, never another's on the same page. */
const settlingOf = (queryClient: QueryClient) => {
  const held = settling.get(queryClient) ?? new Map<string, object[]>();
  settling.set(queryClient, held);
  return held;
};

/** Heard by `usePendingValue`, so what it shows moves the moment a write is answered or settles. */
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Holds `input` in `scope`'s settling writes of `queryClient` until `settled` ends. */
async function settleOutside(
  queryClient: QueryClient,
  scope: string,
  input: object,
  settled: () => Promise<void>,
) {
  const held = settlingOf(queryClient);
  held.set(scope, [...(held.get(scope) ?? []), input]);
  changed();
  try {
    await settled();
  } finally {
    const left = (held.get(scope) ?? []).filter((one) => one !== input);
    if (left.length > 0) held.set(scope, left);
    else held.delete(scope);
    changed();
  }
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
  /** The reader's Inbox: every write to its groups, so they reach the server in the order made. */
  inbox: () => "inbox",
  /** One Draft of the reader's: its discard, and the restore that undoes it. */
  draft: (draftId: string) => `draft:${draftId}`,
};

/**
 * The inputs of the writes still being sent in `scope`, in the order they were made (web A-3):
 * what a write not on a replicated model shows while it is sent, laid over what a read answered,
 * TanStack's pattern of showing a mutation's own variables, which never writes the cache. A write
 * stops pending once its `invalidates` are read again, so what it showed never flickers back
 * between its answer and that read; a refused one stops pending and the read shows again. Read
 * once, as a route's loader reads it; `usePendingValue` reads it as it changes.
 */
export function pendingValues<I>(queryClient: QueryClient, scope: string): I[] {
  // A write answered and settling outside its scope, or answered at all, shows at once.
  const answeredHere = (settling.get(queryClient)?.get(scope) ?? []) as I[];
  const sending = queryClient
    .getMutationCache()
    .findAll({ status: "pending", predicate: (m) => m.options.scope?.id === scope });
  // A write an undo sends (`sendWrite`) is sent with no variables: it shows nothing while sent.
  return [
    ...answeredHere,
    ...sending.flatMap((m) => {
      const sent = m.state.variables as { input?: I } | undefined;
      return sent?.input === undefined || answeredHere.includes(sent.input) ? [] : [sent.input];
    }),
  ];
}

/** `pendingValues` as it changes: again as a write in `scope` is made, answered, or settles. */
export function usePendingValue<I>(scope: string): I[] {
  const queryClient = useQueryClient();
  useSyncExternalStore(subscribe, () => version);
  // Heard so a write made or ended in the scope draws again; TanStack compares them by reference.
  useMutationState({
    filters: { status: "pending", predicate: (m) => m.options.scope?.id === scope },
    select: (m) => m,
  });
  return pendingValues<I>(queryClient, scope);
}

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
  /**
   * Lets the next write in the scope go once the server answers this one, rather than once its echo
   * and its reads are in: the order the server hears them is kept, and a run of quick writes is not
   * held back behind each echo's wait. While its echo and reads are still to come it shows in
   * `usePendingValue` as a write still being sent.
   */
  releaseOnAnswer?: true;
}

export function useWrite<N extends OperationName>(operation: N, options: WriteOptions<N>) {
  const queryClient = useQueryClient();
  const { invalidates, scope, store, unechoed, onSuccess, resolve, releaseOnAnswer } = options;
  // The writes, by key, whose own change reached the store before they settled.
  const echoes = useRef(new Set<string>());
  // Where each write released at its answer was answered, by key, for its echo outside the scope.
  const answers = useRef(new Map<string, string | undefined>());
  // Each write's input as first sent, which a retry sends again.
  const resolved = useRef(new WeakMap<Sent<Input<N>>, Input<N>>());
  // What each key a form's round holds was sent with, and its send while it is out (web-8, f-6):
  // a key the caller passed alone, let go at a success or at a failure that ends the round.
  const keyed = useRef(new Map<string, { input: string; out: Promise<Output<N>> | undefined }>());
  const shown = useShown();
  const echoing = store !== undefined || unechoed !== undefined;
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
      const { output, syncId } = await sendAnswered(operation, input, {
        idempotencyKey: key,
        made: sent.input,
        problems,
      });
      if (releaseOnAnswer) answers.current.set(key, syncId);
      else if (echoing && (await echoOf(queryClient, syncId))) echoes.current.add(key);
      return output;
    },
    retry: retryTransient,
    retryDelay,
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
    onSettled: async (_output, error, { key, input }, applied) => {
      const syncId = answers.current.get(key);
      answers.current.delete(key);
      const settled = async (echoed: boolean) => {
        await invalidate(queryClient, echoed ? invalidates : [...invalidates, ...(unechoed ?? [])]);
        if (error) applied?.settle?.reject(error);
        else applied?.settle?.resolve();
      };
      if (!(releaseOnAnswer && scope) || error) return settled(echoes.current.delete(key));
      // The scope lets the next write go now; this one's echo and reads come outside it.
      void settleOutside(queryClient, scope, input as object, async () =>
        settled(echoing && (await echoOf(queryClient, syncId))),
      );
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
    /**
     * Sends `input`, under `key` when a form keeps one for its round (`useRoundKey`). A key sent
     * again with another input is refused here, before anything is drawn or sent, as the server
     * would refuse it; sent again with the same input while the first is still out, it is that
     * first send. Within this one write alone: a round sent through another write meets the
     * server's refusal instead.
     */
    mutateAsync: (input: Input<N>, key?: string): Promise<Output<N>> => {
      if (key === undefined) return mutation.mutateAsync({ input, key: uuidv7() });
      const made = hashKey([input]);
      const before = keyed.current.get(key);
      if (before && before.input !== made) return Promise.reject(mismatched());
      if (before?.out) return before.out;
      const out = mutation.mutateAsync({ input, key }).then(
        (output) => {
          keyed.current.delete(key);
          return output;
        },
        (error: unknown) => {
          if (keepsRound(error)) keyed.current.set(key, { input: made, out: undefined });
          else keyed.current.delete(key);
          throw error;
        },
      );
      keyed.current.set(key, { input: made, out });
      return out;
    },
  };
}

/** A key sent again with another input, refused as the server refuses it. */
const mismatched = () =>
  new ApiError(422, {
    error: {
      code: "idempotency_mismatch",
      message: "This idempotency key was already used with a different request.",
      request_id: null,
    },
  });

/**
 * Whether a round goes on under its key after `error`: the server may have done the write, or
 * never heard it, so a press again replays it rather than making a second. A dropped connection or
 * a failure of the server's (a 5xx, after which it lets the key go, or a proxy's after the app
 * committed), a limit's 429, which the server stores under no key, the first send still in flight, a success whose answer could not be read, and
 * anything that is no answer at all (a bug, an abort).
 */
const keepsRound = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.code === "in_flight" ||
  (error.code === "unreadable" && error.status < 400) ||
  isTransient(error);

/** A round's key, and an id for a write whose body names the row it makes (a comment). */
const freshRound = () => ({ key: uuidv7(), id: uuidv7() });

/**
 * One idempotency key for a form's round, and one id for the row its write makes: the key a send
 * uses until the server answers, so a press repeated while the answer is lost replays the first
 * send rather than making a second (docs/api-surface.md, the idempotency key). The round goes on
 * after a dropped connection, a failure of the server's, a send still in flight, and a success
 * whose answer could not be read (`keepsRound`). A success or any other refusal ends it, and the
 * next press is new. An input changed since the key was sent is a new request: the round ends and
 * it is sent once more, under a new key and id. A caller that may send a second request while the
 * first is out names each one (`of`, a comment's body), so each has a round of its own and the
 * second's answer never ends the first's; with no name, the form has one round.
 */
export function useRoundKey() {
  const rounds = useRef(new Map<string, ReturnType<typeof freshRound>>());
  /**
   * One send under the round of `of`, ending it unless what came back keeps it: its own round
   * only, as a second send may have begun another while this one was out.
   */
  const once = async <T>(send: (key: string, id: string) => Promise<T>, of: string): Promise<T> => {
    const mine = rounds.current.get(of) ?? freshRound();
    rounds.current.set(of, mine);
    const end = () => {
      if (rounds.current.get(of) === mine) rounds.current.delete(of);
    };
    try {
      const answer = await send(mine.key, mine.id);
      end();
      return answer;
    } catch (error) {
      if (!keepsRound(error)) end();
      throw error;
    }
  };
  return {
    /**
     * Sends under the key and id of the round `of` names, `id` for a write whose body carries its
     * own.
     */
    send: async <T>(send: (key: string, id: string) => Promise<T>, of = ""): Promise<T> => {
      try {
        return await once(send, of);
      } catch (error) {
        if (error instanceof ApiError && error.code === "idempotency_mismatch")
          return once(send, of);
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
type Reads<N extends OperationName> = Pick<
  WriteOptions<N>,
  "invalidates" | "unechoed" | "scope" | "releaseOnAnswer"
>;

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
  let syncId: string | undefined;
  const mutation = queryClient.getMutationCache().build(queryClient, {
    ...(reads.scope ? { scope: { id: reads.scope } } : {}),
    mutationFn: async () => {
      const sent = await sendAnswered(operation, input, { idempotencyKey: key, made: input });
      syncId = sent.syncId;
      // Released at its answer, its echo is waited for once its scope lets the next write go.
      if (!reads.releaseOnAnswer) echoed = await echoOf(queryClient, syncId);
      return sent.output;
    },
    retry: retryTransient,
    retryDelay,
  });
  try {
    const output = await mutation.execute(undefined);
    if (reads.releaseOnAnswer) echoed = await echoOf(queryClient, syncId);
    return output;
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
