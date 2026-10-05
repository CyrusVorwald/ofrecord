import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CaseActions } from "@/components/case/case-actions";
import { CaseError, CaseNotFound, CasePageSkeleton } from "@/components/case/case-page-states";
import { CaseView } from "@/components/case/case-view";
import { PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { caseOptions, validateCaseSearch } from "@/lib/case";
import { firstView } from "@/lib/case-list";
import { processList } from "@/lib/tables";

/** One case; one that does not exist, an id that is not one, and one hidden all read as not found. */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/$caseId")({
  validateSearch: validateCaseSearch,
  loader: async ({ context: { queryClient, project }, params }) => {
    // Read beside the case, the processes name its version's page and the version it may move to;
    // the page shows without them.
    void queryClient.prefetchQuery(processList(project.id));
    try {
      await queryClient.ensureQueryData(caseOptions(project.id, params.caseId));
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
        throw notFound();
      }
      throw error;
    }
  },
  pendingComponent: () => (
    <Page>
      <CasePageSkeleton />
    </Page>
  ),
  notFoundComponent: () => (
    <Page>
      <CaseNotFound />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <CaseError error={error} />
    </Page>
  ),
  component: CasePage,
});

function CasePage() {
  const { project } = Route.useRouteContext();
  const { caseId } = Route.useParams();
  const search = Route.useSearch();
  const { data: detail } = useSuspenseQuery(caseOptions(project.id, caseId));
  const requirement = detail.evaluation.requirements.find((r) => r.id === search.requirement);
  return (
    <Page
      number={detail.case.number}
      requirement={search.tab ? undefined : requirement?.name}
      actions={<CaseActions detail={detail} />}
    >
      <CaseView detail={detail} />
    </Page>
  );
}

/** From the Project down to the case, and to the requirement open, whose way back is the case. */
function Page({
  number,
  requirement,
  actions,
  children,
}: {
  number?: number;
  requirement?: string | undefined;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { project } = Route.useRouteContext();
  const caseCrumb =
    number === undefined
      ? []
      : [
          {
            label: `Case ${number}`,
            link: (
              <Link to="." search={({ requirement: _requirement, act: _act, ...prev }) => prev} />
            ),
          },
        ];
  return (
    <>
      <PageHeader
        crumbs={[
          { label: project.name },
          {
            label: "Cases",
            link: (
              <Link
                to="/projects/$projectSlug/cases"
                params={{ projectSlug: project.slug }}
                search={firstView}
              />
            ),
          },
          ...caseCrumb,
          ...(requirement ? [{ label: requirement }] : []),
        ]}
        actions={actions}
      />
      {children}
    </>
  );
}
