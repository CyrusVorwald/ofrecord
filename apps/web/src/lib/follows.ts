import { queryOptions, useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { keys, readFreshness } from "./keys";
import { useWrite } from "./writes";

// A reader's favorite Views and subscriptions to Views (docs/client/lists.md, Favorites
// and subscriptions), as Linear's favorites and view notifications: their own, read from the
// server, and written as soft writes that read the lists again.

export const favoriteViews = queryOptions({
  queryKey: keys.favoriteViews(),
  staleTime: readFreshness.favoriteViews.ms,
  queryFn: ({ signal }) => apiFetch("list-favorite-views", {}, { signal }),
});

const viewSubscriptions = (projectId: string) =>
  queryOptions({
    queryKey: keys.viewSubscriptions(projectId),
    staleTime: readFreshness.viewSubscriptions.ms,
    queryFn: ({ signal }) =>
      apiFetch("list-view-subscriptions", { project_id: projectId }, { signal }),
  });

/**
 * Whether the reader keeps a View among their favorites and subscribes to it, to new matches and
 * to a matching case's state changing (Linear's "issue status changed"), and the writes that
 * change each.
 */
export function useViewFollows(projectId: string, viewId: string | undefined) {
  const favorite = !!useQuery({ ...favoriteViews, enabled: !!viewId }).data?.items.some(
    (f) => f.view_id === viewId,
  );
  const subscription = useQuery({
    ...viewSubscriptions(projectId),
    enabled: !!viewId,
  }).data?.items.find((s) => s.view_id === viewId);
  const subscribed = !!subscription;
  const statusChanges = subscription?.status_changes ?? false;
  const favorites = { invalidates: [keys.favoriteViews()] };
  const subscriptions = { invalidates: [keys.viewSubscriptions(projectId)] };
  const add = useWrite("favorite-view", favorites);
  const remove = useWrite("unfavorite-view", favorites);
  const subscribe = useWrite("subscribe-view", subscriptions);
  const unsubscribe = useWrite("unsubscribe-view", subscriptions);
  const of = { project_id: projectId, view_id: viewId ?? "" };
  return {
    favorite,
    subscribed,
    statusChanges,
    toggleFavorite: () => (favorite ? remove : add).mutate(of),
    toggleSubscription: () => (subscribed ? unsubscribe : subscribe).mutate(of),
    /** Status changes too, which subscribes; off again keeps the subscription to new matches. */
    toggleStatusChanges: () => subscribe.mutate({ ...of, status_changes: !statusChanges }),
    error: add.error ?? remove.error ?? subscribe.error ?? unsubscribe.error,
  };
}

/** Favorites as the sidebar lists them: those at the top, then each folder's, in their order. Pure. */
export function filedFavorites<F extends { folder: string | null }>(items: readonly F[]) {
  const top = items.filter((f) => f.folder === null);
  const folders: { name: string; items: F[] }[] = [];
  for (const f of items) {
    if (f.folder === null) continue;
    const folder = folders.find((x) => x.name === f.folder);
    if (folder) folder.items.push(f);
    else folders.push({ name: f.folder, items: [f] });
  }
  return { top, folders };
}

/**
 * The writes that file a favorite in a folder, or out of one, and rename a folder (Linear's
 * favorite folders), each call's its own: the folder dialog's refusal is never the menu's.
 */
export function useFolderWrites() {
  const favorites = { invalidates: [keys.favoriteViews()] };
  return {
    file: useWrite("file-favorite-view", favorites),
    rename: useWrite("rename-favorite-folder", favorites),
  };
}

/** Filing a favorite from its menu, at once: a refusal is said as a write's is once it has gone. */
export function useFavoriteFiling() {
  const file = useWrite("file-favorite-view", { invalidates: [keys.favoriteViews()] });
  return {
    file: (f: { project_id: string; view_id: string }, folder: string | null) =>
      file.mutate({ project_id: f.project_id, view_id: f.view_id, folder }),
    error: file.error,
  };
}
