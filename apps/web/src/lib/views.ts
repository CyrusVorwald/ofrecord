import type { ViewRow } from "@ofrecord/schemas";
import type { Input, Output } from "./api";
import { useStoredRows } from "./replica";
import type { Session } from "./session";
import { views } from "./tables";
import { type StoreEdits, type Undo, useUndoableWrite } from "./writes";

// Saving a View is a soft write: the list of Views and the store change at once, the store's change
// rolled back if the server refuses it (docs/client-architecture.md). A change or a delete, once
// applied, is said in a toast with Undo, as Linear's are.

export const viewList = (projectId: string) =>
  views.listOptions({ project_id: projectId, limit: 200 });

type Write = "create-view" | "update-view" | "delete-view";

/** Views by name, by code unit, then the id, as `list-views` orders them. */
const byName = (a: ViewRow, b: ViewRow) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1;

function useViewWrite<N extends Write>(
  name: N,
  projectId: string,
  patch: (rows: ViewRow[], input: Input<N>) => ViewRow[],
  edit: (store: StoreEdits<"view">, input: Input<N>) => void,
  undo: (
    input: Input<N>,
    output: Output<N>,
    before: ViewRow | undefined,
  ) => Undo | undefined = () => undefined,
) {
  const { queryKey } = viewList(projectId);
  return useUndoableWrite(name, {
    invalidates: [queryKey],
    scope: `views:${projectId}`,
    patch: { queryKey, items: patch },
    store: {
      model: "view",
      edit,
    },
    // What the View was before the write: the store's row where it held one, else the list's.
    undo: (input, output, { before, rows }) => {
      const { view_id } = input as { view_id?: string };
      const stored = view_id === undefined ? undefined : before.get(view_id);
      return undo(
        input,
        output,
        (stored as ViewRow | null | undefined) ?? rows?.find((row) => row.id === view_id),
      );
    },
  });
}

/** A Project's Views as the store holds them now, by name, as `list-views` orders them. */
export function useViewRows(rows: ViewRow[], projectId: string): ViewRow[] {
  return useStoredRows("view", rows, { scope: `project:${projectId}`, order: byName }).rows;
}

/** What `create-view` takes to make `row` again, under its own id. */
export const recreated = (row: ViewRow): Input<"create-view"> => ({
  project_id: row.project_id,
  id: row.id,
  name: row.name,
  definition: row.definition,
  ...(row.process_id ? { process_id: row.process_id } : {}),
  is_shared: row.is_shared,
});

/**
 * What `update-view` takes to put back what `input` changed in `before`, against the time the
 * change was stored.
 */
export const reverted = (
  input: Input<"update-view">,
  before: ViewRow,
  updatedAt: string,
): Input<"update-view"> => ({
  project_id: input.project_id,
  view_id: input.view_id,
  expected_updated_at: updatedAt,
  ...(input.definition ? { definition: before.definition } : {}),
  ...(input.process_id !== undefined ? { process_id: before.process_id } : {}),
  ...(input.is_shared !== undefined ? { is_shared: before.is_shared } : {}),
});

/** What the toast says once a View is changed: shared, made private, or saved. */
/** What an update says it did, naming the View: "View Mine shared". */
const changedTitle = (input: Input<"update-view">, name: string) =>
  `View ${name} ${
    input.is_shared === undefined ? "saved" : input.is_shared ? "shared" : "made private"
  }`;

/** The row a View being created has until the server's read replaces it. */
export function pendingRow(
  input: Input<"create-view">,
  projectId: string,
  session: Session,
): ViewRow {
  const now = new Date().toISOString();
  return {
    id: input.id ?? "",
    project_id: projectId,
    name: input.name,
    target: "cases",
    process_id: input.process_id ?? null,
    object_id: null,
    definition: input.definition,
    definition_schema_version: 1,
    owner_actor_id: session.actor.id,
    is_shared: input.is_shared ?? false,
    created_at: now,
    updated_at: now,
    created_by_actor_id: session.actor.id,
    may_change: true,
    may_share: false,
  };
}

/** An update's change to a View's row. */
const updated = (row: ViewRow, input: Input<"update-view">): ViewRow => ({
  ...row,
  ...(input.definition ? { definition: input.definition } : {}),
  ...(input.process_id !== undefined ? { process_id: input.process_id } : {}),
  ...(input.is_shared !== undefined ? { is_shared: input.is_shared } : {}),
});

/**
 * The View writes, each applied in the cache and the store as it is sent. A delete's Undo makes the
 * View again under its id, which reaches the store before `onRestored` opens it, and a change's
 * puts back what it changed, from the row the store held before it.
 */
export function useViewWrites(
  projectId: string,
  session: Session,
  onRestored: (row: ViewRow) => void = () => {},
) {
  const create = useViewWrite(
    "create-view",
    projectId,
    (rows, input) => [...rows, pendingRow(input, projectId, session)].sort(byName),
    (store, input) => store.insert(pendingRow(input, projectId, session)),
  );
  const update = useViewWrite(
    "update-view",
    projectId,
    (rows, input) => rows.map((row) => (row.id === input.view_id ? updated(row, input) : row)),
    (store, input) => store.update(input.view_id, (row) => updated(row, input)),
    (input, output, before) =>
      before && {
        title: changedTitle(input, before.name),
        revert: (send) => send("update-view", reverted(input, before, output.updated_at)),
        // Deleted elsewhere, there is nothing left to put back.
        subject: { model: "view", id: input.view_id },
      },
  );
  const remove = useViewWrite(
    "delete-view",
    projectId,
    (rows, input) => rows.filter((row) => row.id !== input.view_id),
    (store, input) => store.remove(input.view_id),
    (_input, _output, before) =>
      before && {
        title: `View ${before.name} deleted`,
        revert: async (send) => onRestored(await send("create-view", recreated(before))),
      },
  );
  return { create, update, remove };
}
