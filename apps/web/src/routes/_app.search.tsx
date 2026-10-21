import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { matchCount, SearchField, SearchResults } from "@/components/search/search-results";
import { PageHeader } from "@/components/shell/page-header";
import { caseQuery } from "@/lib/case-list";
import { useStoredRows } from "@/lib/replica";
import { caseSearchOptions } from "@/lib/tables";

/** How many cases the page shows, the best of every Project's. */
const SHOWN = 50;

/**
 * Every case a search finds in the Projects the reader can read (`search-cases`), which the
 * palette's last row opens, as Linear's "Go to advanced search" and Slack's "Show results for" do.
 */
export const Route = createFileRoute("/_app/search")({
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === "string" && search.q.trim() !== "" ? { q: search.q.trim() } : {},
  component: SearchPage,
});

function SearchPage() {
  const { q = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { projects } = Route.useRouteContext();
  const found = useQuery({ ...caseSearchOptions(caseQuery(q) || " ", SHOWN), enabled: q !== "" });
  const rows = useStoredRows("case", found.data?.items ?? none).rows;
  const onSearch = useCallback(
    (next: string) => void navigate({ search: next ? { q: next } : {}, replace: true }),
    [navigate],
  );
  return (
    <>
      <PageHeader crumbs={[{ label: "Search" }]} />
      <h1 className="sr-only">Search</h1>
      <div className="flex items-center gap-3 border-b px-4 py-2">
        <SearchField q={q} onSearch={onSearch} />
        <p role="status" className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          {q && found.data ? matchCount(found.data.total) : ""}
        </p>
      </div>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        <SearchResults
          q={q}
          projects={projects}
          items={found.data ? rows : undefined}
          total={found.data?.total}
          error={found.error}
        />
      </div>
    </>
  );
}

const none: never[] = [];
