import type { ViewRow } from "@ofrecord/schemas";
import type { Input } from "./api";
import { useStoredRows } from "./replica";
import type { Session } from "./session";
import { views } from "./tables";
import { type StoreEdits, useWrite } from "./writes";

// Saving a View is a soft write: the list of Views changes at once and is read again once the
// server answers, so a refused write disappears with the read (docs/client-architecture.md).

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
) {
  const { queryKey } = viewList(projectId);
  return useWrite(name, {
    invalidates: [queryKey],
    scope: `views:${projectId}`,
    patch: { queryKey, items: patch },
    store: {
      model: "view",
      edit: edit as (store: StoreEdits<"comment" | "view">, input: Input<N>) => void,
    },
  });
}

/** A Project's Views as the store holds them now, by name, as `list-views` orders them. */
export function useViewRows(rows: ViewRow[], projectId: string): ViewRow[] {
  return useStoredRows("view", rows, { scope: `project:${projectId}`, order: byName }).rows;
}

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
 * The View writes, each applied in the cache and the store as it is sent. Each callback's context
 * is what the write changed in the store and how it stood before (`Applied` in writes.ts), which an
 * undo puts back.
 */
export function useViewWrites(projectId: string, session: Session) {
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
  );
  const remove = useViewWrite(
    "delete-view",
    projectId,
    (rows, input) => rows.filter((row) => row.id !== input.view_id),
    (store, input) => store.remove(input.view_id),
  );
  return { create, update, remove };
}
