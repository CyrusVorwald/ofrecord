import type { QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { ShowMore } from "@/components/show-more";
import { apiFetch, type Output } from "@/lib/api";
import { isFilter } from "@/lib/case-list";
import { readInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useProject } from "@/lib/tables";

// The Decisions and Requirements lists (docs/client-architecture.md, Insights and the Decisions
// list; wave 6): where a drill on their subject lands, each filtered by the case query in its
// address, its filter said in the server's words, its count, its pages, and its coverage line.

type Operation = "list-decisions" | "list-requirements";

/** A list's address: its filter over the subject, and its instant. */
export interface SubjectSearch {
  filter?: QueryFilter | undefined;
  as_of?: string | undefined;
}

const PAGE = 50;

/** Reads a list's address: a filter of the case query's shape, and an instant, each dropped where it is not one. */
export const readSubjectSearch = (search: Record<string, unknown>): SubjectSearch => ({
  filter: isFilter(search.filter) ? search.filter : undefined,
  as_of: readInstant(search.as_of),
});

type Page = Output<"list-decisions"> | Output<"list-requirements">;

/** The pages of a list, the last kept on screen while a changed one is read. */
export function useSubjectList(operation: Operation, search: SubjectSearch) {
  const project = useProject();
  const input = {
    project_id: project.id,
    ...(search.filter ? { filter: search.filter } : {}),
    ...(search.as_of ? { as_of: search.as_of } : {}),
    limit: PAGE,
  };
  return useInfiniteQuery({
    queryKey: keys.subjectList(project.id, operation, input),
    queryFn: ({ pageParam, signal }): Promise<Page> =>
      apiFetch(operation, { ...input, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** The page: its header and count, its controls and filter words, then the rows. */
export function SubjectListPage<I extends { id: string }>({
  title,
  noun,
  query,
  filtered,
  onClear,
  controls,
  row,
}: {
  title: string;
  noun: [string, string];
  query: ReturnType<typeof useSubjectList>;
  filtered: boolean;
  onClear: () => void;
  controls?: ReactNode;
  row: (item: I) => ReactNode;
}) {
  const project = useProject();
  const first = query.data?.pages[0];
  const items = (query.data?.pages.flatMap((p: Page) => p.items as unknown[]) ?? []) as I[];
  return (
    <>
      <PageHeader crumbs={[{ label: project.name }, { label: title }]}>
        {typeof first?.total === "number" && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {first.total}
            <span className="sr-only"> {first.total === 1 ? noun[0] : noun[1]}</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">{title}</h1>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm empty:hidden">
        {controls}
        {first?.filter_words && (
          <p className="flex-1 text-muted-foreground">
            <span className="sr-only">Filtered by </span>
            {first.filter_words}
          </p>
        )}
        {filtered && (
          <Button variant="ghost" size="sm" touch onClick={onClear}>
            Clear filters
          </Button>
        )}
      </div>
      <div
        aria-busy={query.isPlaceholderData || undefined}
        className="flex flex-col transition-opacity aria-busy:opacity-60 md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        {!query.data ? (
          query.error ? (
            <LoadError what={`The ${noun[1]}`} error={query.error} retry={() => query.refetch()} />
          ) : (
            <PageLoading />
          )
        ) : items.length === 0 ? (
          <div className="flex flex-1 p-6">
            <NotHere
              title={filtered ? `No ${noun[1]} match these filters` : `No ${noun[1]} yet`}
              level={2}
            />
          </div>
        ) : (
          <>
            <ul>{items.map((item) => row(item))}</ul>
            <div className="px-4 py-2 empty:hidden">
              <ShowMore pages={query} />
            </div>
            {first?.coverage && (
              <p className="px-4 py-3 text-xs text-muted-foreground">{first.coverage.note}</p>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** One row: a link to its case, "Case 12", its title, and what the row says of it. */
export const rowClasses =
  "flex min-h-11 flex-wrap items-center gap-x-2 px-4 py-2 text-row hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring";
