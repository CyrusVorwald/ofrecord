import { useInfiniteQuery, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { WorkView } from "@/components/work/work-view";
import { caseOptions } from "@/lib/case";
import { useStoredRows } from "@/lib/replica";
import { inbox, unreadCases } from "@/lib/tables";
import { validateWorkSearch, type WorkSearch } from "@/lib/work";

/**
 * What waits on the reader in every Project they can see, then the cases they follow with comments
 * they have not read: the first page after sign-in. From 1280 px the row the search chooses shows
 * beside the list.
 */
export const Route = createFileRoute("/_app/work")({
  validateSearch: validateWorkSearch,
  // The comments are read beside it: a failure there leaves the assignments shown. The case of the
  // row chosen is read beside it too, once the row is known.
  loader: async ({ context: { queryClient }, location }) => {
    void queryClient.prefetchInfiniteQuery(unreadCases);
    const work = await queryClient.ensureInfiniteQueryData(inbox);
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

function WorkPage() {
  const work = useSuspenseInfiniteQuery(inbox);
  // The store keeps each row current: a decided one leaves at once, wherever it was.
  const { rows, hidden } = useStoredRows(
    "assignment",
    useMemo(() => work.data.pages.flatMap((page) => page.items), [work.data]),
    { params: waiting },
  );
  const total = (work.data.pages[0]?.total ?? rows.length + hidden) - hidden;
  const unread = useInfiniteQuery(unreadCases);
  const unreadRows = unread.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Page total={total}>
      <WorkView
        rows={rows}
        more={work}
        comments={{
          rows: unreadRows,
          total: unread.data?.pages[0]?.total ?? unreadRows.length,
          more: unread,
        }}
      />
    </Page>
  );
}

/** The lists' filters, by which the store judges whether a row it holds still belongs. */
const waiting = { mine: true };
/**
 * My work's header: how many wait.
 */
function Page({ total, children }: { total?: number; children: ReactNode }) {
  return (
    <>
      <PageHeader crumbs={[{ label: "My work" }]}>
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
