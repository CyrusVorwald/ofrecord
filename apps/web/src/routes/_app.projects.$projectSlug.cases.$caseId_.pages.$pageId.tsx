import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CaseChildHeader, loadOrNotFound } from "@/components/case/case-child";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageView } from "@/components/pages/page-view";
import { caseOptions } from "@/lib/case";
import { pageOptions } from "@/lib/pages";
import { useProject } from "@/lib/tables";

/** One page of a case (ADR 0016); one that does not exist, or that the reader cannot read, is not found. */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/$caseId_/pages/$pageId")({
  loader: async ({ context: { queryClient, project }, params }) => {
    const at = { project_id: project.id, case_id: params.caseId };
    await loadOrNotFound([
      queryClient.ensureQueryData(caseOptions(project.id, params.caseId)),
      queryClient.ensureQueryData(pageOptions(at, params.pageId)),
    ]);
  },
  pendingComponent: () => (
    <Frame>
      <PageLoading />
    </Frame>
  ),
  notFoundComponent: () => (
    <Frame>
      <p className="px-4 py-6 text-sm text-muted-foreground md:px-8">This page does not exist.</p>
    </Frame>
  ),
  errorComponent: ({ error }) => (
    <Frame>
      <LoadError what="The page" error={error} level={1} />
    </Frame>
  ),
  component: function CasePage() {
    const project = useProject();
    const { caseId, pageId } = Route.useParams();
    return (
      <Frame>
        <PageView
          at={{ project_id: project.id, case_id: caseId, page_id: pageId }}
          projectSlug={project.slug}
        />
      </Frame>
    );
  },
});

/** From the Project down to the case, then the page, whose way back is the case's pages. */
function Frame({ children }: { children: ReactNode }) {
  const project = useProject();
  const { caseId, pageId } = Route.useParams();
  const title = useQuery({
    ...pageOptions({ project_id: project.id, case_id: caseId }, pageId),
    enabled: false,
  }).data?.title;
  return (
    <>
      <CaseChildHeader caseId={caseId} tab="pages" label={title ?? "Page"} />
      {children}
    </>
  );
}
