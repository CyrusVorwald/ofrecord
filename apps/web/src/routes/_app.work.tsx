import { useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo } from "react";
import { DraftsGroup } from "@/components/drafts/draft-rows";
import { RouteLoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { WorkTools } from "@/components/work/work-tools";
import { WorkView } from "@/components/work/work-view";
import { useSame } from "@/hooks/use-same";
import { caseOptions } from "@/lib/case";
import { useHiddenByFilters } from "@/lib/hidden";
import { useStoredRows } from "@/lib/replica";
import { projectList, workList } from "@/lib/tables";
import {
  filtered,
  validateWorkSearch,
  type WorkPatch,
  type WorkSearch,
  workParams,
} from "@/lib/work";

/**
 * What waits on the reader in every Project they can see: the first page after sign-in, Linear's
 * My issues. From 1280 px the row the search chooses shows beside the list.
 */
export const Route = createFileRoute("/_app/work")({
  validateSearch: validateWorkSearch,
  // The list's filters and order are the read's; the row chosen and its document are not.
  loaderDeps: ({ search: { case: _c, requirement: _r, file: _f, ...list } }) => list,
  // The case of the row chosen is read beside it, once the row is known.
  loader: async ({ context: { queryClient }, deps, location }) => {
    const work = await queryClient.ensureInfiniteQueryData(workList(workParams(deps)));
    const search = location.search as WorkSearch;
    const row = work.pages
      .flatMap((page) => page.items)
      .find((r) => r.case_id === search.case && r.requirement_id === search.requirement);
    if (row) void queryClient.prefetchQuery(caseOptions(row.project_id, row.case_id));
    return work;
  },
  pendingComponent: () => (
    <Page>
      <PageLoading />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <RouteLoadError what="Your work" error={error} />
    </Page>
  ),
  component: WorkPage,
});

/** A search less what is unset, so the address names only what is chosen. */
const set = (search: WorkPatch): WorkSearch =>
  Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined));

function WorkPage() {
  const search = Route.useSearch();
  const params = useSame(workParams(search));
  const work = useSuspenseInfiniteQuery(workList(params));
  const projects = useSuspenseQuery(projectList).data.items;
  const navigate = useNavigate();
  // The store keeps each row current: a decided one, or one a change takes out of the filters,
  // leaves at once, wherever it was.
  const { rows, hidden } = useStoredRows(
    "assignment",
    useMemo(() => work.data.pages.flatMap((page) => page.items), [work.data]),
    { params },
  );
  const first = work.data.pages[0];
  const total = (first?.total ?? rows.length + hidden) - hidden;
  // What waits on the reader that the filters leave out (Linear's "hidden by filters").
  const hiddenByFilters = useHiddenByFilters(
    "list-assignments",
    filtered(search) ? workParams({ ...(search.order ? { order: search.order } : {}) }) : undefined,
    total,
  );
  const go = useCallback(
    (patch: WorkPatch) =>
      void navigate({ to: ".", search: (prev: WorkSearch) => set({ ...prev, ...patch }) }),
    [navigate],
  );
  return (
    <Page
      total={total}
      tools={
        <WorkTools
          requirements={first?.requirement_names ?? []}
          projects={projects}
          search={search}
          go={go}
        />
      }
    >
      <WorkView
        rows={rows}
        total={total}
        more={work}
        hiddenByFilters={hiddenByFilters}
        above={<DraftsGroup />}
      />
    </Page>
  );
}

/** My work's header: how many wait, then the list's tools. */
function Page({
  total,
  tools,
  children,
}: {
  total?: number;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader crumbs={[{ label: "My work" }]} actions={tools}>
        {total !== undefined && total > 0 && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {total}
            <span className="sr-only"> waiting</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">My work</h1>
      {children}
    </>
  );
}
