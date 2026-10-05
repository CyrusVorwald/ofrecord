import type { ViewRow } from "@ofrecord/schemas";
import { useQueryClient } from "@tanstack/react-query";
import type { Input } from "./api";
import type { Page } from "./collections";
import type { Session } from "./session";
import { views } from "./tables";
import { useWrite } from "./writes";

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
) {
  const queryClient = useQueryClient();
  const { queryKey } = viewList(projectId);
  return useWrite(name, {
    invalidates: [queryKey],
    scope: `views:${projectId}`,
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Page<ViewRow>>(
        queryKey,
        (before) => before && { ...before, items: patch(before.items, input) },
      );
    },
  });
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

export function useViewWrites(projectId: string, session: Session) {
  const create = useViewWrite("create-view", projectId, (rows, input) =>
    [...rows, pendingRow(input, projectId, session)].sort(byName),
  );
  const update = useViewWrite("update-view", projectId, (rows, input) =>
    rows.map((row) =>
      row.id === input.view_id
        ? {
            ...row,
            ...(input.definition ? { definition: input.definition } : {}),
            ...(input.process_id !== undefined ? { process_id: input.process_id } : {}),
            ...(input.is_shared !== undefined ? { is_shared: input.is_shared } : {}),
          }
        : row,
    ),
  );
  const remove = useViewWrite("delete-view", projectId, (rows, input) =>
    rows.filter((row) => row.id !== input.view_id),
  );
  return { create, update, remove };
}
