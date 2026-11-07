import { type Collection, eq, inArray, or } from "@tanstack/react-db";
import {
  hashKey,
  type Query,
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { apiFetch } from "./api";
import { type InboxRow, inboxKeeps } from "./inbox";
import { keys } from "./keys";
import { staleAfter } from "./stale-after";
import {
  type Change,
  createStore,
  type DataOf,
  type Held,
  type Kept,
  type Model,
  type Store,
} from "./store";
import { createSync, type Sync } from "./sync";
import { assignmentMeets, type WorkParams } from "./work";

// The client store wired to the app (docs/client-architecture.md, The client store): one store and
// one cursor per query client, the reads that fill it, the lists it keeps current, and the lists
// only the server can say a row has joined.

type Params = Record<string, unknown>;

/** What a read the store mirrors says about itself, in its query's `meta`. */
interface Stored {
  model: Model;
  /** The list's input, by which the store judges whether a row it holds still belongs. */
  params?: Params;
  /** A whole list, which a row of its scope that the delta names joins. */
  scope?: string | null;
}

const storedOf = (query: Pick<Query, "meta">): Stored | undefined =>
  (query.meta as { stored?: Stored } | undefined)?.stored;
/** A read who may see what is judged again by: one the store mirrors, or the case page's. */
const rechecked = (query: Pick<Query, "meta">) =>
  storedOf(query) !== undefined || query.meta?.recheck === true;

export interface Replica {
  store: Store;
  sync: Sync;
}

const replicas = new WeakMap<QueryClient, Replica>();

/** The store and cursor of a query client, made with it. */
export function replicaOf(queryClient: QueryClient): Replica {
  let replica = replicas.get(queryClient);
  if (!replica) {
    replica = createReplica(queryClient);
    replicas.set(queryClient, replica);
  }
  return replica;
}

function createReplica(queryClient: QueryClient): Replica {
  const store = createStore();
  const sync = createSync({
    delta: (after) => apiFetch("get-sync-delta", { after, limit: 500 }),
    apply: (delta) => {
      const { changes, entrants } = store.apply(delta);
      readMembership(queryClient, changes, entrants);
    },
    recheck: (projects) => recheck(queryClient, projects),
    reader: () => queryClient.getQueryData<{ actor: { id: string } }>(keys.session())?.actor.id,
    reset: () => {
      store.clear();
      void queryClient.invalidateQueries({ predicate: rechecked });
    },
  });
  // A read that leaves the cache lets go of its rows.
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "removed") store.release(event.query.queryHash);
  });
  return { store, sync };
}

/** Rows a read answered, held under the read's cache entry, at the position it was read. */
export function hold<M extends Model>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  model: M,
  rows: { id: string; data: DataOf<M> }[],
  at: string | undefined,
  options: { replace?: boolean; scope?: string | null } = {},
) {
  if (at === undefined) return;
  const { store, sync } = replicaOf(queryClient);
  store.put(hashKey(queryKey), model, rows, at, options);
  sync.observe(at);
}

/** The rows of a list's cached answer, whole or page by page. */
const rowsOf = (data: unknown): { id: string }[] => {
  const value = data as { items?: { id: string }[]; pages?: { items: { id: string }[] }[] };
  return value.pages ? value.pages.flatMap((page) => page.items) : (value.items ?? []);
};

// Which of a list's filters the client can judge from a case's row, each by a field it compares for
// equality; for any other, only the server can say whether a changed row still belongs.
const judged = new Set([
  "project_id",
  "process_id",
  "process_version_id",
  "record_id",
  "final_state",
]);
const paging = new Set(["sort", "direction", "group", "limit", "cursor"]);
/**
 * A search for a whole number is the case number alone, on the server as here. Any other search is
 * the server's: it matches words in any order, a Party's name, a requirement and whom a case waits
 * on (`caseSearch`), none of which the row says.
 */
const numberSearch = (q: unknown): q is string => typeof q === "string" && /^\d{1,9}$/.test(q);
const unjudged = (params: Params) =>
  Object.entries(params).some(
    ([k, v]) =>
      v !== undefined && !judged.has(k) && !paging.has(k) && !(k === "q" && numberSearch(v)),
  );

/**
 * Whether a case's row meets the filters the client can judge, as `list-cases` would. A text search
 * it cannot judge, so a row there meets it, and `needsRead` asks the server.
 */
export function caseMeets(params: Params, row: DataOf<"case">): boolean {
  const same = (field: "project_id" | "process_id" | "process_version_id" | "record_id") =>
    params[field] === undefined || params[field] === row[field];
  if (
    !(same("project_id") && same("process_id") && same("process_version_id") && same("record_id"))
  )
    return false;
  if (params.final_state !== undefined && params.final_state !== (row.final_state ?? "active"))
    return false;
  return !numberSearch(params.q) || row.number === Number(params.q);
}

/** Whether a row the store holds still shows in a list: one closed or filtered out leaves it. */
export function keeps(model: Model, params: Params, row: unknown): boolean {
  if (model === "assignment") return assignmentMeets(params, row as DataOf<"assignment">);
  if (model === "case") return caseMeets(params, row as DataOf<"case">);
  if (model === "inbox") return inboxKeeps(params, row as InboxRow);
  return true;
}

const groupOf = (params: Params, row: DataOf<"case">) =>
  params.group === "process"
    ? row.process_id
    : params.group === "final_state"
      ? (row.final_state ?? "active")
      : "";

/** What says whose an assignment is; a change to it may move it into or out of My work. */
const whose = (row: DataOf<"assignment">) =>
  [
    row.assignee_actor_id,
    row.assignee_role,
    row.claimable,
    row.claimed_by,
    row.on_behalf_of,
  ].join();

/**
 * An open assignment that may be the reader's to act on; the server's predicate decides. A pool's
 * row counts whether or not the reader may claim it: a pool of one, the reader alone, offers no
 * claim (only-you) and is still theirs.
 */
const maybeMine = (row: DataOf<"assignment">, me: string | undefined) =>
  row.status === "open" &&
  (row.assignee_actor_id === me ||
    row.assignee_role !== null ||
    row.claimable ||
    row.claimed_by === me ||
    row.on_behalf_of !== null);

function caseNeedsRead(
  params: Params,
  before: DataOf<"case"> | undefined,
  after: DataOf<"case">,
  shown: boolean,
) {
  if (!caseMeets(params, after)) return false;
  if (!shown) return true;
  if (unjudged(params)) return true;
  return before !== undefined && groupOf(params, before) !== groupOf(params, after);
}

/**
 * Whether a list must be read again for a row the delta changed, since only the server can place
 * it: a row that may have joined the list, or one shown whose change the client cannot judge. A
 * row shown that the client can judge changes in place, and one that left is hidden, unread.
 */
export function needsRead(
  model: Model,
  params: Params,
  change: { before: unknown; after: unknown },
  shown: boolean,
  me?: string,
): boolean {
  if (change.after === null) return false;
  if (model === "case")
    return caseNeedsRead(
      params,
      change.before as DataOf<"case"> | undefined,
      change.after as DataOf<"case">,
      shown,
    );
  // A new group joins the inbox through its scope; only a process filter is the server's to judge.
  if (model === "inbox") return !shown && params.process_id !== undefined;
  if (model !== "assignment") return false;
  return assignmentNeedsRead(
    params,
    change.before as DataOf<"assignment"> | undefined,
    change.after as DataOf<"assignment">,
    shown,
    me,
  );
}

/**
 * Whether My work must be read again for an assignment the delta changed: one not shown that may
 * be the reader's and meets the list's filters, which only the server can place in its order; or
 * one shown that still meets them whose holder changed, or whose deadline moved in a list ordered
 * by deadline. One that no longer meets them is hidden without a read (`keeps`).
 */
function assignmentNeedsRead(
  params: Params,
  before: DataOf<"assignment"> | undefined,
  after: DataOf<"assignment">,
  shown: boolean,
  me: string | undefined,
): boolean {
  if (!assignmentMeets(params as Partial<WorkParams>, after)) return false;
  if (!shown) return maybeMine(after, me);
  if (before === undefined) return false;
  return (
    whose(before) !== whose(after) || (params.sort === "due" && before.due_at !== after.due_at)
  );
}

const membershipModels = new Set<Model>(["case", "assignment", "inbox"]);

/** Reads again each list a change may have joined or moved within, as the server orders it. */
function readMembership(queryClient: QueryClient, changes: Change[], entrants: Kept[]) {
  const me = queryClient.getQueryData<{ actor: { id: string } }>(keys.session())?.actor.id;
  const changed = [
    ...changes,
    ...entrants.map((row) => ({
      model: row.model,
      id: row.id,
      before: undefined,
      after: row.data,
    })),
  ];
  if (!changed.some((c) => membershipModels.has(c.model))) return;
  for (const query of queryClient.getQueryCache().getAll()) {
    const stored = storedOf(query);
    if (!stored || !membershipModels.has(stored.model) || query.state.data === undefined) continue;
    const shown = new Map(rowsOf(query.state.data).map((row) => [row.id, row]));
    const read = changed.some(
      (c) =>
        c.model === stored.model &&
        needsRead(
          stored.model,
          stored.params ?? {},
          { before: c.before ?? shown.get(c.id), after: c.after },
          shown.has(c.id),
          me,
        ),
    );
    if (read) staleAfter(queryClient, { queryKey: query.queryKey, exact: true });
  }
}

/** The Project a read is bounded by, from the `project_id` its key names; none for the others. */
function projectOfKey(queryKey: readonly unknown[]): string | undefined {
  for (const part of queryKey)
    if (typeof part === "object" && part !== null && "project_id" in part) {
      const project = (part as { project_id: unknown }).project_id;
      if (typeof project === "string") return project;
    }
  return undefined;
}

/**
 * Checks the reads held again where the reader's reads changed: `projects`, or everywhere (null).
 * Who may read what changed: every read the store mirrors is made again, those on screen now and
 * the rest when next shown, and a row no read answers again leaves the store (ADR 0011). A read on
 * its way that nothing shows yet, as a route's loader makes, is marked stale rather than dropped,
 * since dropping it would cancel it and fail the page waiting for it; it is read again once shown.
 */
function recheck(queryClient: QueryClient, projects: ReadonlySet<string> | null) {
  for (const query of queryClient.getQueryCache().getAll()) {
    if (!rechecked(query)) continue;
    const bound = projectOfKey(query.queryKey);
    if (projects !== null && bound !== undefined && !projects.has(bound)) continue;
    const exact = { queryKey: query.queryKey, exact: true };
    if (query.isActive()) staleAfter(queryClient, exact);
    else if (query.state.fetchStatus === "fetching")
      void queryClient.invalidateQueries({ ...exact, refetchType: "none" });
    else queryClient.removeQueries(exact);
  }
}

/**
 * A list's rows as the store holds them now: each row shown takes the store's newer content, a row
 * gone, or changed since it was read so that it no longer meets the list, leaves it (`hidden` counts
 * those), and in a whole list the rows of its scope the store gained since follow, in `order`.
 */
export function overlay<T extends { id: string }>(
  model: Model,
  rows: readonly T[],
  held: readonly Held[],
  options: { params?: Params; scope?: string | null; order?: (a: T, b: T) => number } = {},
): { rows: T[]; hidden: number } {
  const params = options.params ?? {};
  const byId = new Map(held.map((row) => [row.id, row]));
  const out: T[] = [];
  let hidden = 0;
  for (const row of rows) {
    const found = byId.get(row.id);
    // The server placed the row as read; the client judges only a row changed since.
    const data = (found ? found.data : row) as T | null;
    if (data && (data === row || keeps(model, params, data))) out.push(data);
    else hidden++;
  }
  if (options.scope) {
    const shown = new Set(rows.map((row) => row.id));
    const joined = held
      .filter(
        (row) =>
          !shown.has(row.id) &&
          row.scope === options.scope &&
          row.data &&
          keeps(model, params, row.data),
      )
      .map((row) => row.data as unknown as T)
      .sort((a, b) => byCreation(a, b));
    out.push(...joined);
  }
  if (options.order) out.sort(options.order);
  return { rows: out, hidden };
}

const byCreation = (a: unknown, b: unknown) => {
  const at = (row: unknown) => String((row as { created_at?: string }).created_at ?? "");
  return at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0;
};

/** The rows the store holds of a model by id, and of a scope, kept current as it changes. */
function useHeld(model: Model, ids: string[], scope: string | null | undefined): Held[] {
  const { store } = replicaOf(useQueryClient());
  const collection = store.collections[model];
  const named = ids.join();
  const held = useMemo(
    () => heldRows(collection, named, scope ?? null),
    [collection, named, scope],
  );
  return useSyncExternalStore(held.subscribe, held.rows, held.rows);
}

/**
 * The rows of `collection` that `ids` (joined by commas) name or `scope` holds, as one array that
 * is made again only when one of them changes, as `useSyncExternalStore` asks. A subscription to
 * the collection's changes, not a live query: the `where` builders leave the live-query engine out
 * of the store's chunk (DECISIONS.md, TanStack DB).
 */
function heldRows(collection: Collection<Held, string>, ids: string, scope: string | null) {
  const named = new Set(ids ? ids.split(",") : []);
  const ours = (row: Held | undefined) =>
    row !== undefined && (named.has(row.id) || (scope !== null && row.scope === scope));
  const read = () =>
    scope === null
      ? [...named].flatMap((id) => collection.get(id) ?? [])
      : [...collection.values()].filter(ours);
  let rows = read();
  return {
    rows: () => rows,
    subscribe(changed: () => void) {
      const subscription = collection.subscribeChanges(
        () => {
          rows = read();
          changed();
        },
        {
          where: (row) =>
            scope !== null
              ? or(inArray(row.id, [...named]), eq(row.scope, scope))
              : inArray(row.id, [...named]),
        },
      );
      // A change between the first render and this subscription is read now.
      const now = read();
      if (now.length !== rows.length || now.some((row, i) => row !== rows[i])) rows = now;
      return () => subscription.unsubscribe();
    },
  };
}

/**
 * A list read through the store: its rows as `overlay` makes them, from the read's own rows, which
 * still say which rows the list holds and in what order.
 */
export function useStoredRows<T extends { id: string }>(
  model: Model,
  rows: readonly T[],
  options: {
    params?: Params;
    scope?: string | null;
    order?: (a: T, b: T) => number;
    /** A read as of an instant, which no change reaches: its rows as read. */
    past?: boolean;
  } = {},
): { rows: T[]; hidden: number } {
  const { params, scope, order, past } = options;
  const held = useHeld(model, past ? [] : rows.map((row) => row.id), past ? null : scope);
  return useMemo(
    () =>
      overlay(model, rows, past ? [] : held, {
        ...(params ? { params } : {}),
        ...(scope ? { scope } : {}),
        ...(order ? { order } : {}),
      }),
    [model, rows, held, params, scope, order, past],
  );
}
