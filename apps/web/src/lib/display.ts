import type { ViewRow } from "@ofrecord/schemas";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { queryOptions, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { useOnline } from "./online";
import { sameValue } from "./same-value";
import { useSession } from "./session";
import { useViewWrites } from "./views";
import { scopes, useWrite } from "./writes";

// A reader's own display of a list (docs/client/lists.md, Display): their order, groupings,
// columns, and finished Cases, kept on the server for them alone, over the View's default for
// everyone, as Linear keeps a ViewPreferences row per reader; and the filter they last used on it,
// which the list's plain address brings back. Changing either never changes the View, and the
// reader's other open pages follow (`view_preference.changed`, src/lib/events.ts).

type Preferences = Output<"list-view-preferences">;
type Preference = Preferences["items"][number];
type Display = NonNullable<Input<"set-view-preference">["display"]>;
/** A list's Insights reading (wave 6): measure, slice, segment, bucket, percentiles, and display. */
export type Reading = NonNullable<Input<"set-view-preference">["insight"]>;

export const viewPreferences = (projectId: string) =>
  queryOptions({
    queryKey: keys.viewPreferences(projectId),
    queryFn: ({ signal }) =>
      apiFetch("list-view-preferences", { project_id: projectId }, { signal }),
  });

/** The parts of a display that differ from `base`, which is what a reader's preference keeps. */
function changedFrom<D extends object>(display: D, base: D): Display {
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(display)) {
    const was = base[key as keyof D];
    if (!sameValue(value, was)) changed[key] = value;
  }
  return changed as Display;
}

/** A display as everyone sees a View, then as this reader does. */
export function displays(view: View, preference: Pick<Preference, "display"> | undefined) {
  const base = viewDisplay(view);
  const own = { ...base, ...(preference?.display ?? {}) } as ListDisplay;
  return { base, own, differs: Object.keys(changedFrom(own, base)).length > 0 };
}

/** The display a list is read with: the address's, over the reader's own, over the View's. */
export const shownDisplay = (
  search: CasesSearch,
  view: View,
  preferences: Pick<Preferences, "items"> | undefined,
) =>
  displayOf(
    search,
    displays(
      view,
      preferences?.items.find((p) => p.view_key === viewKeyOf(view)),
    ).own,
  );

/** What one write changes of the reader's row of a list; a part not named stays as it is. */
type Change = { display?: Display; filter?: QueryFilter | null; insight?: Reading | null };

/** The reader's row of a list once `change` is laid over `was`. */
const changed = (key: string, was: Preference | undefined, change: Change): Preference => ({
  view_key: key,
  display: change.display ?? was?.display ?? {},
  filter: change.filter === undefined ? (was?.filter ?? null) : change.filter,
  insight: change.insight === undefined ? (was?.insight ?? null) : change.insight,
  updated_at: new Date().toISOString(),
});

/**
 * The reader's row of a list, by its key, as the cache holds it, with the writes still being sent
 * in its scope laid over it in the order they were made: a read answered meanwhile, as the first of
 * two quick changes settles, never shows an earlier change over a later one (sweep web A-2; RL-8a,
 * review N2). This is TanStack's pattern of showing a mutation's own variables while it is pending,
 * with no state of our own. A reset names none of a row's parts and puts its display back.
 */
function usePreference(projectId: string, key: string) {
  const held = useQuery(viewPreferences(projectId)).data?.items.find((p) => p.view_key === key);
  const sending = useMutationState({
    filters: {
      status: "pending",
      predicate: (m) => m.options.scope?.id === scopes.viewPreference(projectId, key),
    },
    select: (m) => (m.state.variables as { input?: Change } | undefined)?.input,
  });
  return sending.reduce<Preference | undefined>(
    (row, input) =>
      !input
        ? row
        : changed(
            key,
            row,
            "display" in input || "filter" in input || "insight" in input ? input : { display: {} },
          ),
    held,
  );
}

/**
 * Puts the reader's row of a list in the cache as it is sent, so the list answers at once; the
 * parts not named stay as they are, and a row that keeps nothing leaves.
 */
function useStore(projectId: string, key: string) {
  const queryClient = useQueryClient();
  return (change: Change) =>
    queryClient.setQueryData<Preferences>(keys.viewPreferences(projectId), (held) => {
      const others = (held?.items ?? []).filter((p) => p.view_key !== key);
      const row = changed(
        key,
        held?.items.find((p) => p.view_key === key),
        change,
      );
      const empty = Object.keys(row.display).length === 0 && row.filter === null;
      return { items: empty && !row.insight ? others : [...others, row] };
    });
}

/**
 * The writes to the reader's row of a list, all in its one scope, so they land in the order the
 * reader made them, whichever part of the row each changes (sweep web A-2): `save` and `reset`, and
 * `store`, which puts the row in the cache as it is sent.
 */
function usePreferenceWrites(projectId: string, key: string) {
  const options = {
    invalidates: [keys.viewPreferences(projectId)],
    scope: scopes.viewPreference(projectId, key),
  };
  return {
    save: useWrite("set-view-preference", options),
    reset: useWrite("reset-view-preference", options),
    store: useStore(projectId, key),
  };
}

/**
 * The reader's display of a View: everyone's default, their own over it, whether the two differ,
 * and the writes that change theirs, reset it, or make theirs the default for everyone.
 */
export function useListDisplay(projectId: string, view: View) {
  return useKeyedDisplay(projectId, viewKeyOf(view), viewDisplay(view));
}

/**
 * The reader's display of the list `key` names over `base`, everyone's default: a case list's, or
 * an Object's Records' (wave 7, `records:<object id>` or a Records View's `view:<id>`), the one
 * owner of a reader's own display for every list.
 */
export function useKeyedDisplay<D extends object>(projectId: string, key: string, base: D) {
  const preference = usePreference(projectId, key);
  const own = { ...base, ...(preference?.display ?? {}) } as D;
  const differs = Object.keys(changedFrom(own, base)).length > 0;
  const { save, reset, store } = usePreferenceWrites(projectId, key);
  return {
    base,
    display: own,
    differs,
    /** Changes the reader's own display: what `change` names over theirs now. */
    change(change: Partial<D>) {
      const display = changedFrom({ ...own, ...change }, base);
      store({ display });
      save.mutate({ project_id: projectId, view_key: key, display });
    },
    /** Puts the reader's display back to the View's; a remembered filter stays. */
    reset() {
      store({ display: {} });
      reset.mutate({ project_id: projectId, view_key: key });
    },
    error: save.error ?? reset.error,
  };
}

/**
 * The filter the reader last used on a list, which its plain address brings back, as Linear
 * remembers a view's last filter; `remember` keeps another, and null forgets it, back to the
 * View's own. Offline it is kept in this tab alone and not queued: a filter is a convenience, not a
 * change waiting to be sent, so it is not counted as one or asked about on leaving.
 */
export function useRememberedFilter(projectId: string, view: View) {
  const key = viewKeyOf(view);
  const { save, store } = usePreferenceWrites(projectId, key);
  // A filter remembered or forgotten and still being sent is the one that holds, whatever a read
  // answered meanwhile brings back (`usePreference`). A read is not cancelled: one still on its
  // first answer would leave the page with nothing to show.
  const remembered = usePreference(projectId, key)?.filter ?? null;
  const online = useOnline();
  return {
    remembered,
    remember(filter: QueryFilter | null) {
      store({ filter });
      if (online) save.mutate({ project_id: projectId, view_key: key, filter });
    },
    error: save.error,
  };
}

/**
 * The reader's Insights reading of a list (wave 6): their own over the View's default for everyone
 * over `fallback`, as Linear keeps `ViewPreferences.insights` per reader with an organization row
 * for everyone's; `change` keeps theirs, `reset` drops it back to the View's.
 */
export function useOwnReading(projectId: string, view: View, fallback: Reading) {
  const own = usePreference(projectId, viewKeyOf(view))?.insight;
  const shared = view.row?.definition.insight;
  const { save, store } = usePreferenceWrites(projectId, viewKeyOf(view));
  const write = (insight: Reading | null) => {
    store({ insight });
    save.mutate({ project_id: projectId, view_key: viewKeyOf(view), insight });
  };
  return {
    reading: own ?? shared ?? fallback,
    /** Whether the reader's own differs from everyone's. */
    differs: own !== null && own !== undefined,
    change: (reading: Reading) => write(reading),
    reset: () => write(null),
    error: save.error,
  };
}

/**
 * The control that makes the reader's display the View's, named for whom it changes, as its
 * confirmation names them: everyone, on a shared View; on a private one the reader alone, so never
 * "for everyone" (clarity critique, lists).
 */
export const setDefaultLabel = (shared: boolean | undefined): string =>
  shared === false ? "Set as this view's default" : "Set default for everyone";

/**
 * Set default for everyone, the one owner for every list (docs/client/lists.md, Display):
 * the reader's display made the View's for everyone with `update-view`, and their own put back to
 * it only once the server confirms, so a refusal (the View changed since, or no connection) keeps
 * what they chose; and whom it changes, as the confirmation names it. Absent where the reader may
 * not change the View.
 */
export function useSetDefault(
  projectId: string,
  projectName: string,
  row: ViewRow | undefined,
  onConfirmed: () => void,
) {
  const writes = useViewWrites(projectId, useSession());
  return {
    defaultFor: row && {
      whom: row.is_shared
        ? `everyone who opens ${row.name} in ${projectName}`
        : `you alone, since ${row.name} is a private view`,
      shared: row.is_shared,
    },
    /** Sends `definition`, the View's with the reader's display over it. */
    setDefault: row?.may_change
      ? (definition: ViewRow["definition"]) =>
          writes.update.mutate(
            {
              project_id: projectId,
              view_id: row.id,
              expected_updated_at: row.updated_at,
              definition,
            },
            { onSuccess: onConfirmed },
          )
      : undefined,
    error: writes.update.error,
  };
}
