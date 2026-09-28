import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AssignmentList, AssignmentListSkeleton } from "@/components/assignment-list";
import { NothingWaiting } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageHeader } from "@/components/shell/page-header";
import { inbox } from "@/lib/tables";

/** What waits on the reader in every Project they can see: the first page after sign-in. */
export const Route = createFileRoute("/_app/work")({
  loader: ({ context: { queryClient } }) => queryClient.ensureInfiniteQueryData(inbox),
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
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(inbox);
  const rows = data.pages.flatMap((page) => page.items);
  const total = data.pages[0]?.total ?? rows.length;
  return (
    <Page total={total}>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        {rows.length > 0 ? (
          <AssignmentList
            rows={rows}
            total={total}
            projects={projects}
            more={
              hasNextPage
                ? { loading: isFetchingNextPage, load: () => void fetchNextPage() }
                : undefined
            }
          />
        ) : (
          <div className="flex flex-1 p-6">
            <NothingWaiting />
          </div>
        )}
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
