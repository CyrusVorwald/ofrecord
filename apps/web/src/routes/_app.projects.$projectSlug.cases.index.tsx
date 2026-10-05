import { Button } from "@ofrecord/ui/components/button";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useCallback } from "react";
import { CaseList, CaseListError, CaseListSkeleton } from "@/components/cases/case-list";
import { FilterBar } from "@/components/cases/filter-bar";
import { NewCaseLink } from "@/components/cases/new-case-link";
import { ViewsBar } from "@/components/cases/views-bar";
import { EnableTemplateLink, NoCases, NotHere } from "@/components/empty-states";
import { PageHeader } from "@/components/shell/page-header";
import {
  type CasesSearch,
  listInput,
  openView,
  sameList,
  validateCasesSearch,
  viewFrom,
  withoutFilters,
} from "@/lib/case-list";
import { startableProcesses } from "@/lib/intake";
import { mayRun, useSession } from "@/lib/session";
import { cases, processList } from "@/lib/tables";
import { viewList } from "@/lib/views";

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
      <CaseListSkeleton />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <CaseListError error={error} />
    </Page>
  ),
  component: CasesPage,
});

function CasesPage() {
  const { project } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const go = useCallback(
    (next: CasesSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, ...options }),
    [navigate],
  );
  const input = listInput(project.id, search);
  const { data, error, isPlaceholderData, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery({ ...cases.infiniteListOptions(input), placeholderData: keepPreviousData });
  const view = viewFrom(search, useSuspenseQuery(viewList(project.id)).data.items);
  const { mayStart, mayEnable } = useStart();
  if (!data) {
    return <Page>{error ? <CaseListError error={error} /> : <CaseListSkeleton />}</Page>;
  }
  const rows = data.pages.flatMap((page) => page.items);
  const first = data.pages[0];
  const empty = () => {
    if (search.q) {
      const { q: _q, ...rest } = search;
      return (
        <NotHere
          title="No cases match this search"
          back={
            <Button variant="outline" onClick={() => go(rest)} touch>
              Clear search
            </Button>
          }
        />
      );
    }
    if (!sameList(search, view.search)) {
      return (
        <NotHere
          title="No cases match these filters"
          back={
            <Button
              variant="outline"
              onClick={() =>
                go(view.id === "all" ? withoutFilters(search) : openView(view.id, view.search))
              }
              touch
            >
              Clear filters
            </Button>
          }
        />
      );
    }
    const inProject: Record<string, string> = {
      active: `No active cases in ${project.name}`,
      mine: `Nothing in ${project.name} is waiting on you`,
      overdue: `No active case in ${project.name} is overdue`,
    };
    const title = view.row ? "No cases match this view" : inProject[view.id];
    return title ? (
      <NotHere title={title} />
    ) : (
      <NoCases
        start={
          (mayStart && <NewCaseLink projectSlug={project.slug} />) ||
          (mayEnable && <EnableTemplateLink projectSlug={project.slug} />)
        }
      />
    );
  };
  return (
    <Page total={first?.total ?? undefined}>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 md:block md:border-b-0 md:p-0">
        <ViewsBar projectId={project.id} search={search} go={go} />
        <FilterBar projectId={project.id} search={search} go={go} />
      </div>
      <div
        aria-busy={isPlaceholderData || undefined}
        className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        {rows.length > 0 ? (
          <CaseList
            rows={rows}
            list={JSON.stringify(input)}
            pending={isPlaceholderData}
            projectSlug={project.slug}
            group={input.group ?? "none"}
            groupTotals={first?.group_totals ?? null}
            more={
              hasNextPage && !isPlaceholderData
                ? { loading: isFetchingNextPage, load: () => void fetchNextPage(), error }
                : undefined
            }
          />
        ) : (
          <div className="flex flex-1 p-6">{empty()}</div>
        )}
      </div>
    </Page>
  );
}

/** The header names the list and how many cases match, and offers a new case to a reader who may. */
function Page({ total, children }: { total?: number | undefined; children: ReactNode }) {
  const { project } = Route.useRouteContext();
  const { mayStart } = useStart();
  return (
    <>
      <PageHeader
        crumbs={[{ label: project.name }, { label: "Cases" }]}
        actions={mayStart && <NewCaseLink projectSlug={project.slug} header />}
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

/** Whether the reader may start a case, which needs a process, or else enable a template. */
function useStart() {
  const { project } = Route.useRouteContext();
  const session = useSession();
  const startable = useQuery(startableProcesses(project.id)).data?.items.length;
  return {
    mayStart: !!startable && mayRun(session, "start-case", project.id),
    mayEnable: startable === 0 && mayRun(session, "enable-template", project.id),
  };
}
