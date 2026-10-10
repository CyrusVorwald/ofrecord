import type { RequirementEvaluation } from "@ofrecord/schemas";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CaseActions } from "@/components/case/case-actions";
import { CaseNotFound } from "@/components/case/case-page-states";
import { CaseView } from "@/components/case/case-view";
import { DecideControl } from "@/components/case/decide-control";
import { closedSearch, closeRequirement } from "@/components/case/requirement-detail";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { caseOptions, validateCaseSearch } from "@/lib/case";
import { processList, useProject } from "@/lib/tables";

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
      <PageLoading />
    </Page>
  ),
  notFoundComponent: () => (
    <Page>
      <CaseNotFound projectSlug={useProject().slug} />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <LoadError what="The case" error={error} level={1} />
    </Page>
  ),
  component: CasePage,
});

function CasePage() {
  const project = useProject();
  const { caseId } = Route.useParams();
  const search = Route.useSearch();
  const { data: detail } = useSuspenseQuery(caseOptions(project.id, caseId));
  const requirement = detail.evaluation.requirements.find((r) => r.id === search.requirement);
  return (
    <Page
      number={detail.case.number}
      requirement={search.tab ? undefined : requirement}
      actions={
        <>
          <DecideControl detail={detail} />
          <CaseActions detail={detail} />
        </>
      }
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
  requirement?: RequirementEvaluation | undefined;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const project = useProject();
  const navigate = useNavigate();
  const caseCrumbs =
    number === undefined
      ? []
      : requirement
        ? [
            {
              label: `Case ${number}`,
              // The way back closes the requirement onto its row.
              link: (
                <Link
                  to="."
                  search={closedSearch}
                  onClick={closeRequirement(navigate, requirement.id)}
                />
              ),
            },
            { label: requirement.name },
          ]
        : [{ label: `Case ${number}` }];
  return (
    <>
      <PageHeader crumbs={[...casesCrumbs(project), ...caseCrumbs]} actions={actions} />
      {children}
    </>
  );
}
