import type { ViewRow } from "@ofrecord/schemas";
import { queryOptions } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { keys } from "./keys";
import { useStoredRows } from "./replica";
import { mayShareViews, type Session } from "./session";
import { views } from "./tables";
import { type StoreEdits, type Undo, useUndoableWrite, useWrite } from "./writes";

// Saving a View is a soft write: the store, and so the list of Views, changes at once, rolled back if
// the server refuses it (docs/client-architecture.md). A change or a delete, once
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
    store: { model: "view", edit },
    // What the View was before the write: the store's row, which every read of the list fills.
    undo: (input, output, { before }) => {
      const { view_id } = input as { view_id?: string };
      const was = view_id === undefined ? undefined : before.get(view_id);
      return undo(input, output, (was as ViewRow | null | undefined) ?? undefined);
    },
  });
}

/** A Project's Views as the store holds them now, by name, as `list-views` orders them. */
export function useViewRows(rows: ViewRow[], projectId: string): ViewRow[] {
  // A View of Records, which the store holds beside them, is not one of the case list's.
  return useStoredRows("view", rows, { scope: `project:${projectId}`, order: byName }).rows.filter(
    (row) => row.target === "cases",
  );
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
  ...(input.name !== undefined ? { name: before.name } : {}),
  ...(input.definition ? { definition: before.definition } : {}),
  ...(input.process_id !== undefined ? { process_id: before.process_id } : {}),
  ...(input.is_shared !== undefined ? { is_shared: before.is_shared } : {}),
});

/** What an update says it did, naming the View: "View Mine saved", "View Mine renamed to Ours". */
const changedTitle = (input: Input<"update-view">, name: string) =>
  input.name !== undefined && input.name !== name
    ? `View ${name} renamed to ${input.name}`
    : `View ${name} ${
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
    target: input.target ?? "cases",
    process_id: input.process_id ?? null,
    object_id: input.object_id ?? null,
    definition: input.definition,
    definition_schema_version: 2,
    owner_actor_id: session.actor.id,
    is_shared: input.is_shared ?? false,
    created_at: now,
    updated_at: now,
    created_by_actor_id: session.actor.id,
    may_change: true,
    may_share: mayShareViews(session, projectId),
  };
}

/** An update's change to a View's row. */
const updated = (row: ViewRow, input: Input<"update-view">): ViewRow => ({
  ...row,
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.definition ? { definition: input.definition } : {}),
  ...(input.process_id !== undefined ? { process_id: input.process_id } : {}),
  ...(input.is_shared !== undefined ? { is_shared: input.is_shared } : {}),
});

/**
 * The View writes, each applied in the store as it is sent. A delete's Undo makes the
 * View again under its id, which reaches the store before `onRestored` opens it, and a change's
 * puts back what it changed, from the row the store held before it.
 */
export function useViewWrites(
  projectId: string,
  session: Session,
  onRestored: (row: ViewRow) => void = () => {},
) {
  const create = useViewWrite("create-view", projectId, (store, input) =>
    store.insert(pendingRow(input, projectId, session)),
  );
  const update = useViewWrite(
    "update-view",
    projectId,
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
    (store, input) => store.remove(input.view_id),
    (_input, _output, before) =>
      before && {
        title: `View ${before.name} deleted`,
        revert: async (send) => onRestored(await send("create-view", recreated(before))),
      },
  );
  return { create, update, remove };
}

/**
 * The View writes that change what others see, which wait for the server and offer no Undo
 * (FB-2; review B1, S2): a View saved shared, Visible to, and deleting a shared View or one whose
 * owner follows it. On the server, making a View private or deleting it removes other people's
 * favorites, subscriptions and pins, which nothing brings back. Nothing is painted before the
 * answer; the list of Views is read again with it, which shows the change.
 */
export function useConfirmedViewWrites(projectId: string) {
  // Who follows a View changes with them, so a later question reads it again (review R2-S1).
  const reads = {
    invalidates: [viewList(projectId).queryKey, keys.viewReaches(projectId)],
    scope: `views:${projectId}`,
  };
  return {
    create: useWrite("create-view", reads),
    share: useWrite("update-view", reads),
    remove: useWrite("delete-view", reads),
  };
}

/**
 * Whom a View reaches beyond its owner, read afresh each time its confirmation opens
 * (`get-view-reach`; review R2-S1): others favorite and follow it at any time, and the question's
 * stated consequence must be true as it is asked.
 */
export const viewReach = (projectId: string, viewId: string) =>
  queryOptions({
    queryKey: keys.viewReach(projectId, viewId),
    staleTime: 0,
    queryFn: ({ signal }) =>
      apiFetch("get-view-reach", { project_id: projectId, view_id: viewId }, { signal }),
  });
