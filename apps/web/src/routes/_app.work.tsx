import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AssignmentList, AssignmentListSkeleton } from "@/components/assignment-list";
import { NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { PageHeader } from "@/components/shell/page-header";
import { inbox, unreadCases } from "@/lib/tables";

/**
 * What waits on the reader in every Project they can see, then the cases they follow with comments
 * they have not read: the first page after sign-in.
 */
export const Route = createFileRoute("/_app/work")({
  // The comments are read beside it: a failure there leaves the assignments shown.
  loader: ({ context: { queryClient } }) => {
    void queryClient.prefetchInfiniteQuery(unreadCases);
    return queryClient.ensureInfiniteQueryData(inbox);
  },
  pendingComponent: () => (
    <Page>
      <AssignmentListSkeleton />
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
  const { projects } = Route.useRouteContext();
  const work = useSuspenseInfiniteQuery(inbox);
  const rows = work.data.pages.flatMap((page) => page.items);
  const total = work.data.pages[0]?.total ?? rows.length;
  const unread = useInfiniteQuery(unreadCases);
  const unreadRows = unread.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Page total={total}>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        {rows.length === 0 && (
          // With comments below it, it takes only its own room.
          <div className={cn("flex p-6", unreadRows.length === 0 && "flex-1")}>
            <NotHere
              title="Nothing is waiting on you"
              description="When a case needs you to decide or add something, it appears here."
              level={2}
            />
          </div>
        )}
        <AssignmentList
          rows={rows}
          projects={projects}
          more={work}
          comments={{
            rows: unreadRows,
            total: unread.data?.pages[0]?.total ?? unreadRows.length,
            more: unread,
          }}
        />
      </div>
    </Page>
  );
}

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
