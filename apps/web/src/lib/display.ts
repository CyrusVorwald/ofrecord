import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import {
  type CasesSearch,
  displayOf,
  type ListDisplay,
  type View,
  viewDisplay,
  viewKeyOf,
} from "./case-list";
import { keys } from "./keys";
import { useWrite } from "./writes";

// A reader's own display of a list (docs/client-architecture.md, Display): their order, groupings,
// columns, and finished Cases, kept on the server for them alone, over the View's default for
// everyone, as Linear keeps a ViewPreferences row per reader. Changing it never changes the View.

type Preferences = Output<"list-view-preferences">;
type Preference = Preferences["items"][number];
type Display = Input<"set-view-preference">["display"];

export const viewPreferences = (projectId: string) =>
  queryOptions({
    queryKey: keys.viewPreferences(projectId),
    queryFn: ({ signal }) =>
      apiFetch("list-view-preferences", { project_id: projectId }, { signal }),
  });

/** The parts of a display that differ from `base`, which is what a reader's preference keeps. */
function changedFrom(display: ListDisplay, base: ListDisplay): Display {
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(display)) {
    const was = base[key as keyof ListDisplay];
    if (JSON.stringify(value) !== JSON.stringify(was)) changed[key] = value;
  }
  return changed as Display;
}

/** A display as everyone sees a View, then as this reader does. */
export function displays(view: View, preference: Preference | undefined) {
  const base = viewDisplay(view);
  const own = { ...base, ...(preference?.display ?? {}) } as ListDisplay;
  return { base, own, differs: Object.keys(changedFrom(own, base)).length > 0 };
}

/** The display a list is read with: the address's, over the reader's own, over the View's. */
export const shownDisplay = (
  search: CasesSearch,
  view: View,
  preferences: Preferences | undefined,
) =>
  displayOf(
    search,
    displays(
      view,
      preferences?.items.find((p) => p.view_key === viewKeyOf(view)),
    ).own,
  );

/**
 * The reader's display of a View: everyone's default, their own over it, whether the two differ,
 * and the writes that change theirs, reset it, or make theirs the default for everyone.
 */
export function useListDisplay(projectId: string, view: View) {
  const queryClient = useQueryClient();
  const key = keys.viewPreferences(projectId);
  const preference = useQuery(viewPreferences(projectId)).data?.items.find(
    (p) => p.view_key === viewKeyOf(view),
  );
  const { base, own, differs } = displays(view, preference);
  const save = useWrite("set-view-preference", { invalidates: [key] });
  const reset = useWrite("reset-view-preference", { invalidates: [key] });
  /** Puts the reader's row in the cache as it is sent, so the list answers at once. */
  const store = (display: Display | null) =>
    queryClient.setQueryData<Preferences>(key, (held) => {
      const others = (held?.items ?? []).filter((p) => p.view_key !== viewKeyOf(view));
      if (display === null) return { items: others };
      const row: Preference = {
        view_key: viewKeyOf(view),
        display,
        insight: preference?.insight ?? null,
        updated_at: new Date().toISOString(),
      };
      return { items: [...others, row] };
    });
  return {
    base,
    display: own,
    differs,
    /** Changes the reader's own display: what `change` names over theirs now. */
    change(change: Partial<ListDisplay>) {
      const display = changedFrom({ ...own, ...change }, base);
      store(display);
      save.mutate({ project_id: projectId, view_key: viewKeyOf(view), display });
    },
    /** Puts the reader's display back to the View's. */
    reset() {
      store(null);
      reset.mutate({ project_id: projectId, view_key: viewKeyOf(view) });
    },
    error: save.error ?? reset.error,
  };
}
