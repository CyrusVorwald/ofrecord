import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AssignmentList, AssignmentListSkeleton } from "@/components/assignment-list";
import { NothingWaiting } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageHeader } from "@/components/shell/page-header";
import { UnreadCases } from "@/components/unread-cases";
import { inbox, unreadCases } from "@/lib/tables";

/**
 * What waits on the reader in every Project they can see, then the cases they follow with comments
 * they have not read: the first page after sign-in.
 */
export const Route = createFileRoute("/_app/work")({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureInfiniteQueryData(inbox),
      queryClient.ensureInfiniteQueryData(unreadCases),
    ]),
  pendingComponent: () => (
    <Page>
      <AssignmentListSkeleton />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <div className="flex flex-col gap-2 px-4 py-6">
        <h2 className="text-sm font-medium">Your work could not be loaded</h2>
        <ErrorMessage error={error} />
      </div>
    </Page>
  ),
  component: WorkPage,
});

function WorkPage() {
  const { projects } = Route.useRouteContext();
  const work = useSuspenseInfiniteQuery(inbox);
  const rows = work.data.pages.flatMap((page) => page.items);
  const total = work.data.pages[0]?.total ?? rows.length;
  const unread = useSuspenseInfiniteQuery(unreadCases);
  const unreadRows = unread.data.pages.flatMap((page) => page.items);
  return (
    <Page total={total}>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        {rows.length > 0 ? (
          <AssignmentList rows={rows} total={total} projects={projects} more={work} />
        ) : (
          // With comments below it, it takes only its own room.
          <div className={cn("flex p-6", unreadRows.length === 0 && "flex-1")}>
            <NothingWaiting />
          </div>
        )}
        <UnreadCases
          rows={unreadRows}
          total={unread.data.pages[0]?.total ?? unreadRows.length}
          projects={projects}
          more={unread}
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
