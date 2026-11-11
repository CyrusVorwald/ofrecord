import type { QueryCondition, QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type InfiniteData,
  keepPreviousData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { requirementSearch } from "@/components/case/requirement-detail";
import { NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { rowLink } from "@/components/list-rows";
import { ListLoading } from "@/components/page-loading";
import { ConditionChips } from "@/components/query/condition-chips";
import { fieldGroups, joined, QueryFilterMenu } from "@/components/query/query-filter-menu";
import { copyLinkAction, openLinkAction, RowMenu } from "@/components/row-menu";
import { PageHeader } from "@/components/shell/page-header";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import { grouped, noun as nounFor } from "@/lib/format";
import type { ListField } from "@/lib/query-fields";
import {
  type SubjectOperation,
  type SubjectPage,
  type SubjectSearch,
  subjectListOptions,
} from "@/lib/subject-search";
import type { Project } from "@/lib/tables";

// The Decisions and Requirements lists (docs/client/lists.md, Insights and the Decisions
// list; wave 6, and lists a person works in, wave 7): where a drill on their subject lands, each
// filtered by the case query in its address through the one Filter menu over the subject's fields,
// its filter said in the server's words, its count, its pages, its coverage line, and its keys.

/** The pages of a list, the last kept on screen while a changed one is read. */
export const useSubjectList = <O extends SubjectOperation>(
  operation: O,
  projectId: string,
  search: SubjectSearch,
) =>
  useInfiniteQuery({
    ...subjectListOptions(operation, projectId, search),
    placeholderData: keepPreviousData,
  });

/** One row of a list: its link, given the keys' props, the menu's name, and the address it opens. */
export interface SubjectRow {
  label: string;
  href: string;
  link: (props: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>) => ReactNode;
}

/**
 * A row that opens its case on its requirement, as each list's rows do: `row(item, label, content)`
 * gives its link, drawn as `content`, the menu's name, and its address.
 */
export function useCaseRows(project: Project) {
  const router = useRouter();
  return (
    item: { case_id: string; requirement_id: string },
    label: string,
    content: ReactNode,
  ): SubjectRow => {
    const to = {
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: project.slug, caseId: item.case_id },
      search: requirementSearch(item.requirement_id)({}),
    } as const;
    return {
      label,
      href: router.buildLocation(to).href,
      link: (props) => (
        <Link {...to} {...props} className={rowClasses}>
          {content}
        </Link>
      ),
    };
  };
}

/** Whether its read is out: the first, or one again while the last answer stays shown. */
const readOut = (query: { isLoading: boolean; isPlaceholderData: boolean }) =>
  query.isLoading || query.isPlaceholderData;

/**
 * The page: its header and count, the Filter menu over the subject's fields with a chip for each
 * condition, the filter in the server's words, then the rows, which j and k or the arrows move
 * through from the moment they show, Enter opens, and a right press or Shift with F10 gives a menu
 * (Open, Copy link), as the case list's rows (principle 6).
 */
export function SubjectListPage<P extends SubjectPage>({
  project,
  title,
  noun,
  query,
  search,
  fields,
  onFilter,
  onReach,
  row,
}: {
  project: Project;
  title: string;
  noun: [string, string];
  query: UseInfiniteQueryResult<InfiniteData<P>>;
  search: SubjectSearch;
  fields: ListField[];
  /** A new filter, or none to clear it. */
  onFilter: (filter: QueryFilter | undefined) => void;
  /** The Filter control reached for, before its menu opens, which reads what the menu offers. */
  onReach?: () => void;
  row: (item: P["items"][number]) => SubjectRow;
}) {
  const navigate = useNavigate();
  const first = query.data?.pages[0];
  const items: P["items"][number][] = [];
  for (const page of query.data?.pages ?? []) items.push(...page.items);
  const filtered = search.filter !== undefined;
  const busy = readOut(query);
  const { itemProps, focusFirstLoaded } = useListNavigation(
    items.map((item) => item.id),
    undefined,
    query.isFetchingNextPage,
    { primary: true },
  );
  return (
    <>
      <PageHeader crumbs={[{ label: project.name }, { label: title }]}>
        {typeof first?.total === "number" && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {grouped(first.total)}
            <span className="sr-only"> {nounFor(first.total, ...noun)}</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">{title}</h1>
      <div className="flex flex-wrap items-center gap-1 border-b px-4 py-2 text-sm">
        <QueryFilterMenu
          groups={fieldGroups(fields)}
          noun={noun}
          onAdd={(condition: QueryCondition) => onFilter(joined(search.filter, condition))}
          onReach={onReach}
        />
        <ConditionChips
          tree={search.filter}
          fieldOf={(key) => fields.find((f) => f.key === key)}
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
        aria-busy={busy || undefined}
        className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        {/* Under the header, the filter bar and the crumbs, its first read too
            (docs/client-architecture.md, Loading). */}
        <ListLoading active={busy} what={noun[1]} />
        {!query.data ? (
          query.error ? (
            <LoadError what={`The ${noun[1]}`} error={query.error} retry={() => query.refetch()} />
          ) : null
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
                    actions={rowActions(shown.href, navigate)}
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
const rowActions = (
  href: string,
  navigate: (options: { href: string }) => Promise<unknown>,
): Action[] => [openLinkAction(href, navigate), copyLinkAction(href)];

/**
 * One row: what it is about first, then quieter, at its end, its case, "Case 12 Harbor Office
 * Supply", so a case's title no longer leads four rows in a row (CL-6).
 */
export const rowClasses = cn(
  rowLink,
  // The row standard (VS-1, VS-2): 44 px, a 16 px line centred from 768 px; the meta 12 px.
  "flex min-h-11 min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs md:flex-nowrap md:items-center md:py-3.5",
);
