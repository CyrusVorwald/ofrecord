import { queryOptions, useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { keys } from "./keys";
import { useWrite } from "./writes";

// A reader's favourite Views and subscriptions to Views (docs/client-architecture.md, Favorites
// and subscriptions), as Linear's favorites and view notifications: their own, read from the
// server, and written as soft writes that read the lists again.

export const favouriteViews = queryOptions({
  queryKey: keys.favouriteViews(),
  queryFn: ({ signal }) => apiFetch("list-favourite-views", {}, { signal }),
});

const viewSubscriptions = (projectId: string) =>
  queryOptions({
    queryKey: keys.viewSubscriptions(projectId),
    queryFn: ({ signal }) =>
      apiFetch("list-view-subscriptions", { project_id: projectId }, { signal }),
  });

/**
 * Whether the reader keeps a View among their favourites and subscribes to it, to new matches and
 * to a matching case's state changing (Linear's "issue status changed"), and the writes that
 * change each.
 */
export function useViewFollows(projectId: string, viewId: string | undefined) {
  const favourite = !!useQuery({ ...favouriteViews, enabled: !!viewId }).data?.items.some(
    (f) => f.view_id === viewId,
  );
  const subscription = useQuery({
    ...viewSubscriptions(projectId),
    enabled: !!viewId,
  }).data?.items.find((s) => s.view_id === viewId);
  const subscribed = !!subscription;
  const statusChanges = subscription?.status_changes ?? false;
  const favourites = { invalidates: [keys.favouriteViews()] };
  const subscriptions = { invalidates: [keys.viewSubscriptions(projectId)] };
  const add = useWrite("favourite-view", favourites);
  const remove = useWrite("unfavourite-view", favourites);
  const subscribe = useWrite("subscribe-view", subscriptions);
  const unsubscribe = useWrite("unsubscribe-view", subscriptions);
  const of = { project_id: projectId, view_id: viewId ?? "" };
  return {
    favourite,
    subscribed,
    statusChanges,
    toggleFavourite: () => (favourite ? remove : add).mutate(of),
    toggleSubscription: () => (subscribed ? unsubscribe : subscribe).mutate(of),
    /** Status changes too, which subscribes; off again keeps the subscription to new matches. */
    toggleStatusChanges: () => subscribe.mutate({ ...of, status_changes: !statusChanges }),
    error: add.error ?? remove.error ?? subscribe.error ?? unsubscribe.error,
  };
}

/** Favourites as the sidebar lists them: those at the top, then each folder's, in their order. Pure. */
export function filedFavourites<F extends { folder: string | null }>(items: readonly F[]) {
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

/** Filing a favourite in a folder, or out of one, and renaming a folder (Linear's favorite folders). */
export function useFavouriteFiling() {
  const favourites = { invalidates: [keys.favouriteViews()] };
  const file = useWrite("file-favourite-view", favourites);
  const rename = useWrite("rename-favourite-folder", favourites);
  return {
    file: (f: { project_id: string; view_id: string }, folder: string | null) =>
      file.mutate({ project_id: f.project_id, view_id: f.view_id, folder }),
    rename: (from: string, to: string) => rename.mutate({ from, to }),
    error: file.error ?? rename.error,
  };
}
