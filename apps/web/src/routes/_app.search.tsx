import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback } from "react";
import { RecordResults } from "@/components/search/record-results";
import { matchCount, SearchPageField, SearchResults } from "@/components/search/search-results";
import { PageHeader } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { caseQuery } from "@/lib/case-list";
import { useStoredRows } from "@/lib/replica";
import { searchText } from "@/lib/search-params";
import { caseSearchOptions, projectList, recordSearch } from "@/lib/tables";

/** How many cases, and how many records, the page shows: the best of every Project's. */
const SHOWN = 50;

type Tab = "cases" | "records";

/**
 * Everything a search finds in the Projects the reader can read, which the palette's last row
 * opens, as Linear's search page does: Cases (`search-cases`) and Records (`search-records`, every
 * open Project's and the Organization's) under their own tabs, each with how many match
 * (records-lists RL-10). The tab is in the address, so Back returns to it.
 */
export const Route = createFileRoute("/_app/search")({
  validateSearch: (search: Record<string, unknown>): { q?: string; type?: "records" } => {
    const q = searchText(search.q);
    return {
      ...(q ? { q } : {}),
      ...(search.type === "records" ? { type: "records" as const } : {}),
    };
  },
  component: SearchPage,
});

function SearchPage() {
  const { q = "", type } = Route.useSearch();
  const tab: Tab = type ?? "cases";
  const navigate = Route.useNavigate();
  // The Projects as they are now, renamed or added since the last navigation, which the route's
  // context took a copy of; read first by `_app`'s beforeLoad, so it never suspends.
  const projects = useSuspenseQuery(projectList).data.items;
  const found = useQuery({ ...caseSearchOptions(caseQuery(q) || " ", SHOWN), enabled: q !== "" });
  const records = useQuery({ ...recordSearch({ q: q || " ", limit: SHOWN }), enabled: q !== "" });
  const rows = useStoredRows("case", found.data?.items ?? none).rows;
  const onSearch = useCallback(
    (next: string) =>
      void navigate({
        search: (was) => ({
          ...(next ? { q: next } : {}),
          ...(was.type ? { type: was.type } : {}),
        }),
        replace: true,
      }),
    [navigate],
  );
  const counts = { cases: found.data?.total, records: records.data?.total };
  return (
    <>
      <PageHeader crumbs={[{ label: "Search" }]} />
      <h1 className="sr-only">Search</h1>
      <div className="flex items-center gap-3 px-4 py-2">
        <SearchPageField q={q} onSearch={onSearch} />
        <p role="status" className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          {q && counts[tab] !== undefined ? matchCount(counts[tab], tab) : ""}
        </p>
      </div>
      <nav aria-label="Search results" className="flex gap-4 border-b px-4">
        {(["cases", "records"] as const).map((t) => (
          <Link
            key={t}
            to="/search"
            search={{ ...(q ? { q } : {}), ...(t === "records" ? { type: t } : {}) }}
            replace
            // The tab is the address's `type`, not the path both share.
            activeOptions={{ exact: true, includeSearch: true }}
            aria-current={t === tab ? "page" : undefined}
            className={tabLink}
          >
            {t === "cases" ? "Cases" : "Records"}
            {q && counts[t] !== undefined && (
              <>
                {" "}
                <span className="ml-1.5 text-muted-foreground tabular-nums">{counts[t]}</span>
              </>
            )}
          </Link>
        ))}
      </nav>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        {tab === "cases" ? (
          <SearchResults
            q={q}
            projects={projects}
            items={found.data ? rows : undefined}
            total={counts.cases}
            error={found.error}
            records={counts.records}
          />
        ) : (
          <RecordResults
            q={q}
            projects={projects}
            items={records.data?.items}
            total={counts.records}
            error={records.error}
          />
        )}
      </div>
    </>
  );
}

const none: never[] = [];
