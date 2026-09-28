import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CaseList, CaseListSkeleton } from "@/components/case-list";
import { PageHeader } from "@/components/shell/page-header";
import { cases } from "@/lib/tables";

const list = (projectId: string) =>
  cases.infiniteListOptions({ project_id: projectId, sort: "updated", direction: "desc" });

export const Route = createFileRoute("/_app/projects/$projectSlug/cases/")({
  loader: ({ context: { queryClient, project } }) =>
    queryClient.ensureInfiniteQueryData(list(project.id)),
  pendingComponent: () => (
    <Page>
      <CaseListSkeleton />
    </Page>
  ),
  component: CasesPage,
});

function CasesPage() {
  const { project } = Route.useRouteContext();
  const { data, hasNextPage, fetchNextPage, isFetchingNextPage } = useSuspenseInfiniteQuery(
    list(project.id),
  );
  const rows = data.pages.flatMap((page) => page.items);
  return (
    <Page count={hasNextPage ? undefined : rows.length}>
      <CaseList
        projectSlug={project.slug}
        rows={rows}
        more={
          hasNextPage
            ? { loading: isFetchingNextPage, load: () => void fetchNextPage() }
            : undefined
        }
      />
    </Page>
  );
}

/** The list's header names it, how many cases it holds once all are read, and its order. */
function Page({ count, children }: { count?: number | undefined; children: ReactNode }) {
  const { project } = Route.useRouteContext();
  return (
    <>
      <PageHeader crumbs={[{ label: project.name }, { label: "Cases" }]}>
        {count !== undefined && (
          <span className="text-sm text-muted-foreground tabular-nums">{count}</span>
        )}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">Last changed first</span>
      </PageHeader>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">{children}</div>
    </>
  );
}
