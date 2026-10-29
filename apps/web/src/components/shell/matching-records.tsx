import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { DatabaseIcon } from "lucide-react";
import { useRested } from "@/hooks/use-rested";
import type { Action } from "@/lib/actions";
import { SEARCH_MS } from "@/lib/case-list";
import { type Project, recordSearch } from "@/lib/tables";

/**
 * "Matching records" in the command palette (wave 7, OR-3), as Attio's and Linear's Cmd-K find
 * records by name: one `search-records` read a moment after the last key, as the case list's
 * search waits, across the Project's objects and the organization's Parties, five at most, each
 * with its object's name beside it; while the next search is read, none found for the last can be
 * chosen.
 */
export function useFoundRecords(project: Project | undefined, typed: string) {
  const q = useRested(typed, SEARCH_MS);
  const navigate = useNavigate();
  const found = useQuery({
    ...recordSearch({ project_id: project?.id ?? "", q, limit: 5 }),
    enabled: !!project && q !== "",
  });
  const searching = typed !== "" && (typed !== q || found.isPending);
  const items = (!searching && found.data?.items) || [];
  if (!project || typed === "" || (items.length === 0 && !searching)) return undefined;
  return {
    /** How many records the Project and the Organization hold that match, read with the best five. */
    total: searching ? undefined : found.data?.total,
    value: "Matching records",
    icon: DatabaseIcon,
    unfiltered: true,
    // As "Matching cases" says while its next search is read, so nothing found earlier is chosen.
    status: searching ? (found.isPaused ? "Waiting for a connection" : "Searching") : undefined,
    items: items.map((r): Action & { value: string } => ({
      id: `record:${r.id}`,
      value: `record:${r.id}`,
      label: r.title,
      detail: r.object_name,
      scope: "global",
      kind: "navigate",
      run: () =>
        navigate({
          to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
          params: { projectSlug: project.slug, objectSlug: r.object_slug, recordId: r.id },
        }),
    })),
  };
}
