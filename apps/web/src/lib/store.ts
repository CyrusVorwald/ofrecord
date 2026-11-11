import type { SyncModel, SyncRow } from "@ofrecord/schemas";
import { type Collection, createCollection } from "@tanstack/react-db";
import type { Output } from "./api";
import { laterOrSame } from "./sync";

// The client store (docs/client-architecture.md, The client store): one TanStack DB collection per
// replicated model, each row as its own read answers it, kept current by the change feed (ADR 0011).

/** The models the store holds: those the delta answers that a list reads. */
export type Model = Exclude<SyncModel, "record" | "document">;

/** A soft write's marks on a row it changed before the server answered. */
type Marks = { pending?: true; saving?: true };
export type DataOf<M extends Model> = Extract<SyncRow, { model: M }>["data"] & Marks;

/**
 * A row as the store holds it: its data, null once the row is gone or no longer readable, the
 * change-feed position it was read at, and the scope a whole list of it is held under.
 */
export interface Held<M extends Model = Model> {
  id: string;
  at: string;
  scope: string | null;
  data: DataOf<M> | null;
}

/** A row the delta changed: what the store held before, and what it holds now. */
export interface Change<M extends Model = Model> {
  model: M;
  id: string;
  before: DataOf<M> | null | undefined;
  after: DataOf<M> | null;
}

type Delta = Pick<Output<"get-sync-delta">, "rows" | "tombstones" | "sync_id">;
export type Kept = Extract<SyncRow, { model: Model }>;
type Gone = { model: Model; id: string };

const models = [
  "case",
  "assignment",
  "comment",
  "view",
  "inbox",
] as const satisfies readonly Model[];

/** Where a whole list of a model's rows is held: a subject's comments, a Project's Views, the inbox. */
export function scopeOf(model: Model, data: unknown): string | null {
  const row = data as Record<string, string | null>;
  if (model === "comment") return row.case_id ? `case:${row.case_id}` : `record:${row.record_id}`;
  if (model === "view") return `project:${row.project_id}`;
  // The reader's inbox is one list whatever its filters: a new group joins whichever is shown.
  if (model === "inbox") return "inbox";
  return null;
}

type Writer = {
  begin: (options?: { immediate?: boolean }) => void;
  write: (
    message: { type: "insert" | "update"; value: Held } | { type: "delete"; key: string },
  ) => void;
  commit: () => void;
};

let stores = 0;

/** What applying a delta gathers: the changes, the entrants, and the rows to write by model. */
interface Applied {
  changes: Change[];
  entrants: Kept[];
  add: (model: Model, row: Held) => void;
}

/** An assignment of a case, with the unread count and title of the case's row, where they changed. */
function withCase(a: Held, row: DataOf<"case">): Held | undefined {
  const mine = a.data as DataOf<"assignment"> | null;
  if (!mine || mine.case_id !== row.id) return undefined;
  if (mine.unread_comments === row.unread_comments && mine.case_title === row.title)
    return undefined;
  return { ...a, data: { ...mine, unread_comments: row.unread_comments, case_title: row.title } };
}

export type Store = ReturnType<typeof createStore>;

/**
 * The store. Rows enter from reads (`put`) and the delta (`apply`); each is kept while a read that
 * holds it is in the cache (`release`), so the store holds no more than the reads it mirrors. A row
 * is replaced only by one read at the same or a later position, so a slow read never overwrites a
 * newer one.
 */
export function createStore() {
  const id = ++stores;
  const writers = new Map<Model, Writer>();
  const held = new Map<Model, Map<string, Held>>(models.map((m) => [m, new Map()]));
  const collections = Object.fromEntries(
    models.map((model) => [
      model,
      createCollection<Held, string>({
        id: `${model}-${id}`,
        getKey: (row) => row.id,
        // The store drops rows itself, when no read holds them.
        gcTime: 0,
        startSync: true,
        sync: {
          rowUpdateMode: "full",
          sync: (params) => {
            writers.set(model, params as unknown as Writer);
            params.markReady();
          },
        },
      }),
    ]),
  ) as unknown as Record<Model, Collection<Held, string>>;
  // Which reads hold which rows, and how many hold each; a whole list holds its scope too.
  const owners = new Map<string, { model: Model; ids: Set<string>; scope: string | null }>();
  const refs = new Map<string, number>();
  const ref = (model: Model, rowId: string) => `${model}:${rowId}`;

  function write(model: Model, rows: Held[], removed: string[] = []) {
    const writer = writers.get(model);
    const table = held.get(model);
    if (!writer || !table || (rows.length === 0 && removed.length === 0)) return;
    // Applied at once, under any soft write still waiting, so the store and its collections agree.
    writer.begin({ immediate: true });
    for (const row of rows) {
      writer.write({ type: table.has(row.id) ? "update" : "insert", value: row });
      table.set(row.id, row);
    }
    for (const key of removed) {
      if (!table.delete(key)) continue;
      writer.write({ type: "delete", key });
    }
    writer.commit();
  }

  /** Rows read at `at` that replace what is held only where it is not newer. */
  function fresher<M extends Model>(
    model: M,
    rows: { id: string; data: DataOf<M> | null }[],
    at: string,
  ) {
    const table = held.get(model);
    return rows
      .filter((row) => {
        const was = table?.get(row.id);
        return !was || laterOrSame(at, was.at);
      })
      .map((row): Held => ({ id: row.id, at, scope: scopeOf(model, row.data), data: row.data }));
  }

  function own(
    owner: string,
    model: Model,
    ids: Iterable<string>,
    scope: string | null,
    replace: boolean,
  ) {
    const was = owners.get(owner);
    const next = new Set(replace || !was ? [] : was.ids);
    for (const rowId of ids) next.add(rowId);
    for (const rowId of next) {
      if (!was?.ids.has(rowId)) refs.set(ref(model, rowId), (refs.get(ref(model, rowId)) ?? 0) + 1);
    }
    owners.set(owner, { model, ids: next, scope: scope ?? was?.scope ?? null });
    if (was && replace)
      unref(
        model,
        [...was.ids].filter((rowId) => !next.has(rowId)),
      );
  }

  function unref(model: Model, ids: string[]) {
    const drop: string[] = [];
    for (const rowId of ids) {
      const left = (refs.get(ref(model, rowId)) ?? 1) - 1;
      if (left > 0) refs.set(ref(model, rowId), left);
      else {
        refs.delete(ref(model, rowId));
        drop.push(rowId);
      }
    }
    write(model, [], drop);
  }

  /** The owners holding a scope: a whole list a row the delta names may enter. */
  const holdersOf = (scope: string | null) =>
    scope === null ? [] : [...owners].filter(([, o]) => o.scope === scope).map(([key]) => key);

  /** A case's row says how many of its comments the reader has not read, and its title, which My work's rows show too. */
  function joinCase(rows: Held[]): Held[] {
    const assignments = [...(held.get("assignment")?.values() ?? [])];
    return rows.flatMap((row) =>
      row.data ? assignments.flatMap((a) => withCase(a, row.data as DataOf<"case">) ?? []) : [],
    );
  }

  /** A row the delta names: taken where a read or a whole list holds it, else an entrant. */
  function take(row: Kept, at: string, into: Applied) {
    const was = held.get(row.model)?.get(row.id);
    const scope = scopeOf(row.model, row.data);
    const holders = was ? [] : holdersOf(scope);
    if (!was && holders.length === 0) {
      into.entrants.push(row);
      return;
    }
    const [next] = fresher(row.model, [row], at);
    if (!next) return;
    into.add(row.model, next);
    for (const owner of holders) own(owner, row.model, [row.id], scope, false);
    into.changes.push({
      model: row.model,
      id: row.id,
      before: was?.data,
      after: row.data,
    } as Change);
  }

  /** A tombstone empties the row it names, where the store holds it. */
  function bury(gone: Gone, at: string, into: Applied) {
    const was = held.get(gone.model)?.get(gone.id);
    if (!was?.data) return;
    into.add(gone.model, { ...was, at, data: null });
    into.changes.push({ model: gone.model, id: gone.id, before: was.data, after: null });
  }

  return {
    collections,
    get: <M extends Model>(model: M, rowId: string) =>
      held.get(model)?.get(rowId) as Held<M> | undefined,
    /**
     * Rows a read answered at `at`, held by `owner`, the read's cache entry: the first page of a list
     * or a whole list replaces what the owner held, a later page adds to it. A whole list names its
     * scope, so a row the delta names in it enters it.
     */
    put<M extends Model>(
      owner: string,
      model: M,
      rows: { id: string; data: DataOf<M> }[],
      at: string,
      options: { replace?: boolean; scope?: string | null } = {},
    ) {
      write(model, fresher(model, rows, at));
      own(
        owner,
        model,
        rows.map((row) => row.id),
        options.scope ?? null,
        options.replace ?? true,
      );
    },
    /** A read left the cache: the rows no other read holds leave the store. */
    release(owner: string) {
      const was = owners.get(owner);
      if (!was) return;
      owners.delete(owner);
      unref(was.model, [...was.ids]);
    },
    /**
     * Applies a delta: each row held, or in a whole list held, takes its new content, and each
     * tombstone empties its row. Answers what changed and the rows no read holds (`entrants`), which
     * only the server can place in a list.
     */
    apply(delta: Delta) {
      const byModel = new Map<Model, Held[]>();
      const into: Applied = {
        changes: [],
        entrants: [],
        add: (model, row) => byModel.set(model, [...(byModel.get(model) ?? []), row]),
      };
      // A record's or a document's row no list reads from the store.
      const kept = (model: SyncModel): model is Model => held.has(model as Model);
      for (const row of delta.rows) if (kept(row.model)) take(row as Kept, delta.sync_id, into);
      for (const gone of delta.tombstones)
        if (kept(gone.model)) bury(gone as Gone, delta.sync_id, into);
      for (const [model, rows] of byModel) write(model, rows);
      write("assignment", joinCase(byModel.get("case") ?? []));
      return { changes: into.changes, entrants: into.entrants };
    },
    /**
     * A command's answer, which the server confirmed at `at`: each assignment of its case the store
     * holds open that the answer's open assignments no longer name is emptied there, so it leaves
     * every list at once. What it became, and any list it joins, the delta says; one at or after
     * `at` replaces it, and none before does.
     */
    confirm(detail: { case: { id: string }; assignments: readonly { id: string }[] }, at: string) {
      const open = new Set(detail.assignments.map((a) => a.id));
      const closed = [...(held.get("assignment")?.values() ?? [])].filter((row) => {
        const data = row.data as DataOf<"assignment"> | null;
        return (
          data?.case_id === detail.case.id &&
          data.status === "open" &&
          !open.has(row.id) &&
          laterOrSame(at, row.at)
        );
      });
      write(
        "assignment",
        closed.map((row) => ({ ...row, at, data: null })),
      );
    },
    /**
     * The reader read a case's comments, which the server confirmed: its row and My work's rows of it
     * (review S5) as held count none unread, until a later read or delta replaces them.
     */
    markRead(caseId: string) {
      const was = held.get("case")?.get(caseId) as Held<"case"> | undefined;
      if (was?.data)
        write("case", [
          { ...was, data: { ...was.data, unread_comments: 0, last_comment_at: null } },
        ]);
      const mine = [...(held.get("assignment")?.values() ?? [])].flatMap((a) => {
        const data = a.data as DataOf<"assignment"> | null;
        return data?.case_id === caseId && data.unread_comments > 0
          ? [{ ...a, data: { ...data, unread_comments: 0 } }]
          : [];
      });
      if (mine.length) write("assignment", mine);
    },
    /** Every row held, emptied: the feed could not resume, so every read is made again. */
    clear() {
      for (const model of models) write(model, [], [...(held.get(model)?.keys() ?? [])]);
      owners.clear();
      refs.clear();
    },
    /** How many rows the store holds, which the reads holding them bound. */
    size: () => models.reduce((n, model) => n + (held.get(model)?.size ?? 0), 0),
  };
}
