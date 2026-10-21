import { useQueries } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { builtInViews, DELIVERY_FAILED_VIEW, gatedViews, listInput } from "./case-list";
import { keys } from "./keys";

/**
 * Whether a Project holds a case a gated built-in View lists, so the View shows only then, as
 * Linear shows no control with nothing behind it: Started by me, Following, No one can act, and
 * Delivery failed. One row read each, the count its first page answers; read again when the list opens,
 * and Delivery failed's when a notice fails (events.ts).
 */
export const viewShown = (projectId: string, view: string) => ({
  queryKey: keys.lists("view-shown", { project_id: projectId, view }),
  queryFn: () =>
    apiFetch("list-cases", {
      ...listInput(projectId, builtInViews.find((v) => v.id === view)?.search ?? {}),
      limit: 1,
    }),
  select: (page: { total: number | null; items: unknown[] }) =>
    (page.total ?? page.items.length) > 0,
});

/** The key a notice's failure makes stale: whether its Project now shows Delivery failed. */
export const deliveryFailingKey = (projectId: string | undefined) =>
  keys.lists("view-shown", {
    ...(projectId ? { project_id: projectId } : {}),
    view: DELIVERY_FAILED_VIEW,
  });

/** The built-in Views a Project's list offers: a gated one only while it holds a case or is open. */
export function useShownBuiltInViews<V extends { id: string }>(
  views: V[],
  projectId: string | undefined,
  currentId?: string,
): V[] {
  const shown = useQueries({
    queries: gatedViews.map((view) => ({
      ...viewShown(projectId ?? "", view),
      enabled: projectId !== undefined,
    })),
  });
  const holds = new Map(gatedViews.map((view, i) => [view, shown[i]?.data === true]));
  return views.filter((v) => !holds.has(v.id) || holds.get(v.id) || v.id === currentId);
}
