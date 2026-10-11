import { useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo } from "react";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { WorkTools } from "@/components/work/work-tools";
import { WorkView } from "@/components/work/work-view";
import { caseOptions } from "@/lib/case";
import { useStoredRows } from "@/lib/replica";
import { projectList, waitingList } from "@/lib/tables";
import { validateWorkSearch, type WorkPatch, type WorkSearch } from "@/lib/work";

/**
 * What waits on the reader in every Project they can see: the first page after sign-in, Linear's
 * My issues. From 1280 px the row the search chooses shows beside the list.
 */
export const Route = createFileRoute("/_app/work")({
  validateSearch: validateWorkSearch,
  // The case of the row chosen is read beside it, once the row is known.
  loader: async ({ context: { queryClient }, location }) => {
    const work = await queryClient.ensureInfiniteQueryData(waitingList);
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
      <LoadError what="Your work" error={error} />
    </Page>
  ),
  component: WorkPage,
});

/** A search less what is unset, so the address names only what is chosen. */
const set = (search: WorkPatch): WorkSearch =>
  Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined));

function WorkPage() {
  const work = useSuspenseInfiniteQuery(waitingList);
  const projects = useSuspenseQuery(projectList).data.items;
  const search = Route.useSearch();
  const navigate = useNavigate();
  // The store keeps each row current: a decided one leaves at once, wherever it was.
  const { rows, hidden } = useStoredRows(
    "assignment",
    useMemo(() => work.data.pages.flatMap((page) => page.items), [work.data]),
    { params: waiting },
  );
  const total = (work.data.pages[0]?.total ?? rows.length + hidden) - hidden;
  const go = useCallback(
    (patch: WorkPatch) =>
      void navigate({ to: ".", search: (prev: WorkSearch) => set({ ...prev, ...patch }) }),
    [navigate],
  );
  return (
    <Page
      total={total}
      tools={<WorkTools rows={rows} projects={projects} search={search} go={go} />}
    >
      <WorkView rows={rows} total={total} more={work} />
    </Page>
  );
}

/** The list's filters, by which the store judges whether a row it holds still belongs. */
const waiting = { mine: true };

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
