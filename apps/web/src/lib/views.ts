import type { ViewRow } from "@ofrecord/schemas";
import type { FormEvent } from "react";
import type { Input, Output } from "./api";
import { uuidv7 } from "./ids";
import { useStoredRows } from "./replica";
import type { Session } from "./session";
import { views } from "./tables";
import { type StoreEdits, type Undo, useUndoableWrite } from "./writes";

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
 * The name a Save view form holds, trimmed, and an id minted for the View it makes, or null for no
 * name; the form's submit goes no further.
 */
export function namedView(event: FormEvent<HTMLFormElement>): { name: string; id: string } | null {
  event.preventDefault();
  const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
  return name ? { name, id: uuidv7() } : null;
}
