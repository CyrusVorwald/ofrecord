import type { QueryCondition, QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { rowLink } from "@/components/list-rows";
import { ListLoading, PageLoading } from "@/components/page-loading";
import { ConditionChips } from "@/components/query/condition-chips";
import { FieldMenu, joined } from "@/components/query/field-menu";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { PageHeader } from "@/components/shell/page-header";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import { apiFetch, type Output } from "@/lib/api";
import { isFilter } from "@/lib/case-list";
import { readInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { ListField } from "@/lib/query-fields";
import { actorDirectory, type Project } from "@/lib/tables";

// The Decisions and Requirements lists (docs/client-architecture.md, Insights and the Decisions
// list; wave 6, and lists a person works in, wave 7): where a drill on their subject lands, each
// filtered by the case query in its address through the one Filter menu over the subject's fields,
// its filter said in the server's words, its count, its pages, its coverage line, and its keys.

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

/** A list's first read: its filter and instant, a page at a time. */
export const subjectInput = (projectId: string, search: SubjectSearch) => ({
  project_id: projectId,
  ...(search.filter ? { filter: search.filter } : {}),
  ...(search.as_of ? { as_of: search.as_of } : {}),
  limit: PAGE,
});

/** The pages of a list, the last kept on screen while a changed one is read. */
export function useSubjectList(operation: Operation, projectId: string, search: SubjectSearch) {
  const input = subjectInput(projectId, search);
  return useInfiniteQuery({
    queryKey: keys.subjectList(projectId, operation, input),
    queryFn: ({ pageParam, signal }): Promise<Page> =>
      apiFetch(operation, { ...input, ...(pageParam ? { cursor: pageParam } : {}) }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

/** One row of a list: its link, given the keys' props, the menu's name, and the address it opens. */
export interface SubjectRow {
  label: string;
  href: string;
  link: (props: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>) => ReactNode;
}

/**
 * The page: its header and count, the Filter menu over the subject's fields with a chip for each
 * condition, the filter in the server's words, then the rows, which j and k or the arrows move
 * through from the moment they show, Enter opens, and a right press or Shift with F10 gives a menu
 * (Open, Copy link), as the case list's rows (principle 6).
 */
export function SubjectListPage<I extends { id: string }>({
  project,
  title,
  noun,
  query,
  search,
  fields,
  onFilter,
  row,
}: {
  project: Project;
  title: string;
  noun: [string, string];
  query: ReturnType<typeof useSubjectList>;
  search: SubjectSearch;
  fields: ListField[];
  /** A new filter, or none to clear it. */
  onFilter: (filter: QueryFilter | undefined) => void;
  row: (item: I) => SubjectRow;
}) {
  const first = query.data?.pages[0];
  const items = (query.data?.pages.flatMap((p: Page) => p.items as unknown[]) ?? []) as I[];
  const filtered = search.filter !== undefined;
  const { itemProps, focusFirstLoaded } = useListNavigation(
    items.map((item) => item.id),
    undefined,
    query.isFetchingNextPage,
    { primary: true },
  );
  const people = useQuery({ ...actorDirectory, enabled: filtered }).data?.items;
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
      <div className="flex flex-wrap items-center gap-1 border-b px-4 py-2 text-sm">
        <FieldMenu
          fields={fields}
          onAdd={(condition: QueryCondition) => onFilter(joined(search.filter, condition))}
        />
        <ConditionChips
          tree={search.filter}
          fieldOf={(key) => fields.find((f) => f.key === key)}
          label={(id) => people?.find((a) => a.id === id)?.display_name ?? id}
          onChange={onFilter}
        />
        {filtered && (
          <Button variant="ghost" size="sm" touch onClick={() => onFilter(undefined)}>
            Clear filters
          </Button>
        )}
        {first?.filter_words && (
          <p className="w-full text-muted-foreground">
            <span className="sr-only">Filtered by </span>
            {first.filter_words}
          </p>
        )}
      </div>
      <div
        aria-busy={query.isPlaceholderData || undefined}
        className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        <ListLoading active={query.isPlaceholderData} what={noun[1]} />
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
            <ul aria-label={title}>
              {items.map((item) => {
                const shown = row(item);
                return (
                  <RowMenu
                    key={item.id}
                    label={shown.label}
                    actions={rowActions(shown.href)}
                    render={<li className="border-b" />}
                  >
                    {shown.link(itemProps(item.id))}
                  </RowMenu>
                );
              })}
            </ul>
            <ShowMore pages={query} onMore={focusFirstLoaded} variant="ghost" />
            {first?.coverage && (
              <p className="px-4 py-3 text-xs text-muted-foreground">{first.coverage.note}</p>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** A row's menu: open it, and copy its address. */
const rowActions = (href: string): Action[] => [
  {
    id: "open",
    label: "Open",
    scope: "row",
    kind: "navigate",
    run: () => document.querySelector<HTMLElement>(`a[href="${href}"]`)?.click(),
  },
  copyLinkAction(href),
];

/**
 * One row: what it is about first, then quieter, at its end, its case, "Case 12 Harbor Office
 * Supply", so a case's title no longer leads four rows in a row (CL-6).
 */
export const rowClasses = cn(
  rowLink,
  // The row standard (VS-1, VS-2): 44 px, a 16 px line centred from 768 px; the meta 12 px.
  "flex min-h-11 min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs md:flex-nowrap md:items-center md:py-3.5",
);
