import type { ViewRow } from "@ofrecord/schemas";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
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

/**
 * The stamps this tab's own changes moved each View through, by View: from the stamp a change was
 * sent against to the one its answer gave, until the View is deleted. Only these move a later
 * change's stamp forward, so a change another device made still refuses one pressed before it.
 */
const caused = new Map<string, Map<string, string>>();

/** The stamp `stamp` became through this tab's own changes of the View, in the order answered. */
function through(viewId: string, stamp: string): string {
  const moves = caused.get(viewId);
  let at = stamp;
  for (let next = moves?.get(at); next !== undefined && next !== at; next = moves?.get(at))
    at = next;
  return at;
}

/** Hears a change's answer: the View moved from the stamp the change was sent against to its own. */
const heard = (input: Input<"update-view">, output: ViewRow) => {
  // A change sent against no stamp moved the View from one this tab cannot name.
  if (input.expected_updated_at === undefined) return;
  const from = through(input.view_id, input.expected_updated_at);
  const moves = caused.get(input.view_id) ?? new Map<string, string>();
  moves.set(from, output.updated_at);
  caused.set(input.view_id, moves);
};

/** A View deleted: nothing will be sent against its stamps again. */
const forget = (input: { view_id: string }) => caused.delete(input.view_id);

/**
 * An update sent against the stamp the change was made against, moved forward past the changes this
 * tab made of the View since (runtime R1-16): a second change made before the first's echo so
 * carries the first's new stamp, and one made against a stamp another device moved is refused.
 */
const againstNewest = (input: Input<"update-view">): Input<"update-view"> =>
  input.expected_updated_at === undefined
    ? input
    : { ...input, expected_updated_at: through(input.view_id, input.expected_updated_at) };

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
  resolve?: (input: Input<N>, queryClient: QueryClient) => Input<N>,
) {
  const { queryKey } = viewList(projectId);
  return useUndoableWrite(name, {
    invalidates: [queryKey],
    scope: `views:${projectId}`,
    store: { model: "view", edit },
    ...(resolve ? { resolve } : {}),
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
    (input, output, before) => {
      heard(input, output);
      return (
        before && {
          title: changedTitle(input, before.name),
          revert: async (send) => {
            const back = reverted(input, before, output.updated_at);
            heard(back, await send("update-view", back));
          },
          // Deleted elsewhere, there is nothing left to put back.
          subject: { model: "view", id: input.view_id },
        }
      );
    },
    againstNewest,
  );
  const remove = useViewWrite(
    "delete-view",
    projectId,
    (store, input) => store.remove(input.view_id),
    (input, _output, before) => {
      forget(input);
      return (
        before && {
          title: `View ${before.name} deleted`,
          revert: async (send) => onRestored(await send("create-view", recreated(before))),
        }
      );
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
    share: useWrite("update-view", {
      ...reads,
      resolve: againstNewest,
      onSuccess: (output, input) => heard(input, output),
    }),
    remove: useWrite("delete-view", { ...reads, onSuccess: (_output, input) => forget(input) }),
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
