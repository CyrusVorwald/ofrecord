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
 * search waits, across the Project's objects and the organization's Parties, or, outside a
 * Project, across every open Project the reader reads (review S4), five at most, each with its
 * object's name beside it; while the next search is read, none found for the last can be chosen.
 * `everywhere` is how many records the search page would find, read across every Project, so the
 * palette's last row never says nothing matches where that page finds a record.
 */
export function useFoundRecords(project: Project | undefined, projects: Project[], typed: string) {
  const q = useRested(typed, SEARCH_MS);
  const navigate = useNavigate();
  const found = useQuery({
    ...recordSearch({ ...(project ? { project_id: project.id } : {}), q, limit: 5 }),
    enabled: q !== "",
  });
  // In a Project, the count the search page gives is read on its own, one row's worth.
  const all = useQuery({ ...recordSearch({ q, limit: 1 }), enabled: !!project && q !== "" });
  const searching = typed !== "" && (typed !== q || found.isPending);
  const everywhere = project ? all.data?.total : found.data?.total;
  const items = (!searching && found.data?.items) || [];
  const under = (projectId: string | null) =>
    (projectId ? projects.find((p) => p.id === projectId) : project) ?? projects[0];
  const group =
    typed === "" || (items.length === 0 && !searching)
      ? undefined
      : {
          value: "Matching records",
          icon: DatabaseIcon,
          unfiltered: true,
          // As "Matching cases" says while its next search is read, so nothing earlier is chosen.
          status: waitingWords(searching, found.isPaused),
          items: recordActions(items, under, navigate),
        };
  return { group, everywhere: searching ? undefined : everywhere };
}

/** What the group says while its next search is read, offline or not. */
const waitingWords = (searching: boolean, paused: boolean) =>
  searching ? (paused ? "Waiting for a connection" : "Searching") : undefined;

type Found = {
  id: string;
  title: string;
  object_slug: string;
  object_name: string;
  project_id: string | null;
};

/** Each record found, opening its page under its Project, or a Party under `under`'s. */
function recordActions(
  items: Found[],
  under: (projectId: string | null) => Project | undefined,
  navigate: ReturnType<typeof useNavigate>,
) {
  return items.flatMap((r): (Action & { value: string })[] => {
    const at = under(r.project_id);
    if (!at) return [];
    return [
      {
        id: `record:${r.id}`,
        value: `record:${r.id}`,
        label: r.title,
        detail: r.object_name,
        scope: "global",
        kind: "navigate",
        run: () =>
          navigate({
            to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
            params: { projectSlug: at.slug, objectSlug: r.object_slug, recordId: r.id },
          }),
      },
    ];
  });
}
