import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo } from "react";
import { CaseList } from "@/components/cases/case-list";
import { CasesAuditPackage } from "@/components/cases/cases-audit-package";
import { FilterBar, focusFilter } from "@/components/cases/filter-bar";
import { NewCaseLink } from "@/components/cases/new-case-link";
import { ViewsBar } from "@/components/cases/views-bar";
import { EnableTemplateLink, NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { HiddenByFilters } from "@/components/hidden-by-filters";
import { PageLoading } from "@/components/page-loading";
import { DECISIONS_ANCHOR } from "@/components/process/decision-measures";
import { PageHeader } from "@/components/shell/page-header";
import {
  type CasesSearch,
  emptyTitle,
  listInput,
  openView,
  packageFilter,
  sameList,
  validateCasesSearch,
  viewFrom,
  withoutFilters,
} from "@/lib/case-list";
import { useHiddenByFilters } from "@/lib/hidden";
import { startableProcesses } from "@/lib/intake";
import { useStoredRows } from "@/lib/replica";
import { mayRun, mayStartCase, useSession } from "@/lib/session";
import { cases, processList, useProject } from "@/lib/tables";
import { useViewRows, viewList } from "@/lib/views";

/**
 * A Project's cases as the address says: which View, which search and filters, what order and
 * grouping. The page waits for its reads when it opens; a change of filter shows the list as it
 * was until the new one is read, so the controls answer at once.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/")({
  validateSearch: validateCasesSearch,
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient, project }, deps, cause }) => {
    const list = cases.infiniteListOptions(listInput(project.id, deps));
    if (cause === "stay") return void queryClient.prefetchInfiniteQuery(list);
    await Promise.all([
      queryClient.ensureInfiniteQueryData(list),
      queryClient.ensureQueryData(viewList(project.id)),
      queryClient.ensureQueryData(processList(project.id)),
      queryClient.ensureQueryData(startableProcesses(project.id)),
    ]);
  },
  pendingComponent: () => (
    <Page>
      <PageLoading />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <LoadError what="The cases" error={error} />
    </Page>
  ),
  component: CasesPage,
});

function CasesPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const go = useCallback(
    (next: CasesSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, ...options }),
    [navigate],
  );
  const input = listInput(project.id, search);
  const query = useInfiniteQuery({
    ...cases.infiniteListOptions(input),
    placeholderData: keepPreviousData,
  });
  const { data, error, isPlaceholderData } = query;
  const view = viewFrom(
    search,
    useViewRows(useSuspenseQuery(viewList(project.id)).data.items, project.id),
  );
  const { mayStart, mayEnable } = useStart();
  // The store keeps each row shown current; the read says which rows the list holds, in order. The
  // previous list, shown while a changed one is read, is judged by nothing it does not say itself.
  const stored = useStoredRows(
    "case",
    useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]),
    query.isPlaceholderData ? {} : { params: input },
  );
  const hidesRows = useHiddenByFilters(
    "list-cases",
    viewInput(project.id, search, view.search),
    isPlaceholderData ? undefined : counted(data?.pages[0]?.total, stored.hidden),
  );
  if (!data) {
    return <Page>{error ? <LoadError what="The cases" error={error} /> : <PageLoading />}</Page>;
  }
  const { rows, hidden } = stored;
  const first = data.pages[0];
  const filter = packageFilter(search);
  // Back to the View's own list, or to every case for All.
  const unfiltered = view.id === "all" ? withoutFilters(search) : openView(view.id, view.search);
  const empty = () => {
    const why = emptyTitle(search, view, project.name);
    if (why.kind === "none") {
      return (
        <NotHere
          title={why.title}
          description="Cases started in this project appear here."
          level={2}
          action={
            (mayStart && <NewCaseLink projectSlug={project.slug} />) ||
            (mayEnable && <EnableTemplateLink projectSlug={project.slug} />)
          }
        />
      );
    }
    const { q: _q, ...unsearched } = search;
    const clear = {
      search: { words: "Clear search", to: unsearched },
      filters: { words: "Clear filters", to: unfiltered },
      view: undefined,
    }[why.kind];
    return (
      <NotHere
        title={why.title}
        level={2}
        action={
          clear && (
            <Button
              variant="outline"
              onClick={() => {
                go(clear.to);
                focusFilter();
              }}
              touch
            >
              {clear.words}
            </Button>
          )
        }
      />
    );
  };
  return (
    <Page
      total={
        isPlaceholderData || typeof first?.total !== "number" ? undefined : first.total - hidden
      }
      processId={search.process_id}
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 md:block md:border-b-0 md:p-0">
        <ViewsBar projectId={project.id} search={search} go={go} />
        <FilterBar projectId={project.id} search={search} go={go} />
      </div>
      <div
        aria-busy={isPlaceholderData || undefined}
        className="flex flex-col transition-opacity aria-busy:opacity-60 md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        {rows.length > 0 && filter && (
          <div className="border-b px-4 py-2">
            <CasesAuditPackage
              key={JSON.stringify(filter)}
              projectId={project.id}
              filter={filter}
            />
          </div>
        )}
        {rows.length > 0 ? (
          <>
            <CaseList
              rows={rows}
              list={JSON.stringify(input)}
              pending={isPlaceholderData}
              projectSlug={project.slug}
              group={input.group ?? "none"}
              groupTotals={first?.group_totals ?? null}
              more={isPlaceholderData ? undefined : query}
            />
            <HiddenByFilters
              count={hidesRows}
              noun={["case", "cases"]}
              onClear={() => {
                go(unfiltered);
                focusFilter();
              }}
            />
          </>
        ) : (
          <div className="flex flex-1 p-6">{empty()}</div>
        )}
      </div>
    </Page>
  );
}

/**
 * The header names the list and how many cases match, offers a new case to a reader who may, and,
 * while the list is one process's, the way to how its decisions are going (wave 6).
 */
function Page({
  total,
  processId,
  children,
}: {
  total?: number | undefined;
  processId?: string | undefined;
  children: ReactNode;
}) {
  const project = useProject();
  const { mayStart } = useStart();
  return (
    <>
      <PageHeader
        crumbs={[{ label: project.name }, { label: "Cases" }]}
        actions={
          <>
            {processId && <InsightsLink processId={processId} />}
            {mayStart && <NewCaseLink projectSlug={project.slug} header />}
          </>
        }
      >
        {total !== undefined && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {total}
            <span className="sr-only"> {total === 1 ? "case" : "cases"}</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">Cases</h1>
      {children}
    </>
  );
}

/** To the process page's "How decisions are going", for a reader who may read it. */
function InsightsLink({ processId }: { processId: string }) {
  const project = useProject();
  const session = useSession();
  const process = useQuery(processList(project.id)).data?.items.find((p) => p.id === processId);
  if (!process || !mayRun(session, "get-process-health", project.id)) return null;
  return (
    <Link
      to="/projects/$projectSlug/processes/$processSlug"
      params={{ projectSlug: project.slug, processSlug: process.slug }}
      hash={DECISIONS_ANCHOR}
      className={buttonVariants({ variant: "ghost", touch: true })}
    >
      Insights
    </Link>
  );
}

/**
 * The View's own list, with the search, while the filters differ from the View's, whose count less
 * the list's is what the filters hide (Linear); undefined while they are the View's.
 */
const viewInput = (projectId: string, search: CasesSearch, viewSearch: CasesSearch) =>
  sameList(search, viewSearch)
    ? undefined
    : listInput(projectId, { ...viewSearch, ...(search.q ? { q: search.q } : {}) });

/** A first page's count less the rows that have left the list since it was read. */
const counted = (total: number | null | undefined, left: number) =>
  typeof total === "number" ? total - left : undefined;

/** Whether the reader may start a case, which needs a process, or else enable a template. */
function useStart() {
  const project = useProject();
  const session = useSession();
  const startable = useQuery(startableProcesses(project.id)).data?.items.length;
  return {
    mayStart: !!startable && mayStartCase(session, project),
    mayEnable: startable === 0 && mayRun(session, "enable-template", project.id),
  };
}
