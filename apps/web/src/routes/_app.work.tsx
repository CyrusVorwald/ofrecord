import { useInfiniteQuery, useQuery, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { SnoozedList } from "@/components/work/snoozed-list";
import { WorkView } from "@/components/work/work-view";
import { caseOptions } from "@/lib/case";
import { useStoredRows } from "@/lib/replica";
import { inbox, snoozedCount, snoozedList, unreadCases } from "@/lib/tables";
import { validateWorkSearch, type WorkSearch } from "@/lib/work";

/**
 * What waits on the reader in every Project they can see, then the cases they follow with comments
 * they have not read: the first page after sign-in. From 1280 px the row the search chooses shows
 * beside the list. `view=snoozed` lists the rows the reader snoozed instead.
 */
export const Route = createFileRoute("/_app/work")({
  validateSearch: validateWorkSearch,
  // The comments are read beside it: a failure there leaves the assignments shown. The case of the
  // row chosen is read beside it too, once the row is known.
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: async ({ context: { queryClient }, location, deps }) => {
    if (deps.view === "snoozed") return queryClient.ensureInfiniteQueryData(snoozedList);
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
  const { view } = Route.useSearch();
  return view === "snoozed" ? <SnoozedPage /> : <WaitingPage />;
}

function WaitingPage() {
  const work = useSuspenseInfiniteQuery(inbox);
  // The store keeps each row current: a decided or snoozed one leaves at once, wherever it was.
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
const snoozedOnly = { mine: true, snoozed: "only" };

function SnoozedPage() {
  const snoozed = useSuspenseInfiniteQuery(snoozedList);
  // A row unsnoozed, decided, or back in My work leaves at once.
  const { rows } = useStoredRows(
    "assignment",
    useMemo(() => snoozed.data.pages.flatMap((page) => page.items), [snoozed.data]),
    { params: snoozedOnly },
  );
  return (
    <Page snoozed>
      <SnoozedList rows={rows} more={snoozed} />
    </Page>
  );
}

/**
 * My work's header: how many wait, and a link to the snoozed rows with how many there are; in the
 * Snoozed view, the way back to My work.
 */
function Page({
  total,
  snoozed = false,
  children,
}: {
  total?: number;
  snoozed?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader
        crumbs={
          snoozed
            ? [{ label: "My work", link: <Link to="/work" /> }, { label: "Snoozed" }]
            : [{ label: "My work" }]
        }
        actions={!snoozed && <SnoozedLink />}
      >
        {total !== undefined && total > 0 && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {total}
            <span className="sr-only"> waiting</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">{snoozed ? "Snoozed" : "My work"}</h1>
      {children}
    </>
  );
}

/** The way to the Snoozed view, and how many are there once read. */
function SnoozedLink() {
  const count = useQuery(snoozedCount).data;
  return (
    <Link
      to="/work"
      search={{ view: "snoozed" }}
      className="flex items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11 md:h-8"
    >
      Snoozed
      {count ? <span className="tabular-nums">{count}</span> : null}
    </Link>
  );
}
