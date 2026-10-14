import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { DELIVERY_FAILED_VIEW } from "./case-list";
import { keys } from "./keys";

/**
 * Whether a Project has an active case whose notice did not reach its person and no one has sorted
 * it out, so the built-in View "Delivery failed" shows only then, as Linear shows no control with
 * nothing behind it. One row read, the count its first page answers; read again when the list opens
 * and when a notice fails (events.ts).
 */
export const deliveryFailing = (projectId: string) => ({
  queryKey: keys.lists("delivery-failing", { project_id: projectId }),
  queryFn: () =>
    apiFetch("list-cases", {
      project_id: projectId,
      delivery_failed: true,
      final_state: "active",
      limit: 1,
    }),
  select: (page: { total: number | null; items: unknown[] }) =>
    (page.total ?? page.items.length) > 0,
});

/** The built-in Views a Project's list offers: Delivery failed only while it holds a case or is open. */
export function useShownBuiltInViews<V extends { id: string }>(
  views: V[],
  projectId: string | undefined,
  currentId?: string,
): V[] {
  const failing = useQuery({
    ...deliveryFailing(projectId ?? ""),
    enabled: projectId !== undefined,
  }).data;
  return views.filter(
    (v) => v.id !== DELIVERY_FAILED_VIEW || failing === true || v.id === currentId,
  );
}
