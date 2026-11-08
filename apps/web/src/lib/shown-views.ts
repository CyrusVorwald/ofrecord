import { useQueries } from "@tanstack/react-query";
import { apiFetch } from "./api";
import {
  builtInViews,
  DELIVERY_FAILED_VIEW,
  gatedViews,
  listInput,
  NO_ONE_VIEW,
} from "./case-list";
import { keys, tableFreshness } from "./keys";
import { mayRun, useSession } from "./session";

/**
 * Whether a Project holds a case a gated built-in View lists, so the View shows only then, as
 * Linear shows no control with nothing behind it: Started by me, Following, No one can act, and
 * Delivery failed. One row read each, the count its first page answers; read again when the list opens,
 * Delivery failed's when a notice fails (events.ts), and Following's when a list's Follow or
 * Unfollow is answered (case-acts.tsx), and the case page's (follow-button.tsx).
 */
export const viewShown = (projectId: string, view: string) => ({
  queryKey: keys.lists("view-shown", { project_id: projectId, view }),
  staleTime: tableFreshness["view-shown"].ms,
  // Cancelled when nothing shows it any more, as the list that showed it closes.
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch(
      "list-cases",
      {
        ...listInput(projectId, builtInViews.find((v) => v.id === view)?.search ?? {}),
        limit: 1,
      },
      { signal },
    ),
  select: (page: { total: number | null; items: unknown[] }) =>
    (page.total ?? page.items.length) > 0,
});

/** The key a notice's failure makes stale: whether its Project now shows Delivery failed. */
export const deliveryFailingKey = (projectId: string | undefined) =>
  keys.lists("view-shown", {
    ...(projectId ? { project_id: projectId } : {}),
    view: DELIVERY_FAILED_VIEW,
  });

/**
 * The built-in Views a Project's list offers: a gated one only while it holds a case or is open;
 * No one can act only to whoever manages assignments there, who can fix what it lists (CL-1).
 */
export function useShownBuiltInViews<V extends { id: string }>(
  views: V[],
  projectId: string | undefined,
  currentId?: string,
): V[] {
  const session = useSession();
  const manages = projectId !== undefined && mayRun(session, "reassign", projectId);
  const gated = gatedViews.filter((view) => view !== NO_ONE_VIEW || manages);
  const shown = useQueries({
    queries: gated.map((view) => ({
      ...viewShown(projectId ?? "", view),
      enabled: projectId !== undefined,
    })),
  });
  const holds = new Map<string, boolean>(gatedViews.map((view) => [view, false]));
  for (const [i, view] of gated.entries()) holds.set(view, shown[i]?.data === true);
  return views.filter((v) => !holds.has(v.id) || holds.get(v.id) || v.id === currentId);
}
