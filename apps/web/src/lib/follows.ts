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
 * Whether the reader keeps a View among their favourites and subscribes to it, and the writes that
 * change either.
 */
export function useViewFollows(projectId: string, viewId: string | undefined) {
  const favourite = !!useQuery({ ...favouriteViews, enabled: !!viewId }).data?.items.some(
    (f) => f.view_id === viewId,
  );
  const subscribed = !!useQuery({
    ...viewSubscriptions(projectId),
    enabled: !!viewId,
  }).data?.items.some((s) => s.view_id === viewId);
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
    toggleFavourite: () => (favourite ? remove : add).mutate(of),
    toggleSubscription: () => (subscribed ? unsubscribe : subscribe).mutate(of),
    error: add.error ?? remove.error ?? subscribe.error ?? unsubscribe.error,
  };
}
