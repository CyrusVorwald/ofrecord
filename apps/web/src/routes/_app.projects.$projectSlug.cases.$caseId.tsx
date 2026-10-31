import type { RequirementEvaluation } from "@ofrecord/schemas";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { AskButton, useAssistantOpen, WithAssistant } from "@/components/assistant/assistant-panel";
import { CaseActions } from "@/components/case/case-actions";
import { CaseNotFound } from "@/components/case/case-page-states";
import { CaseView } from "@/components/case/case-view";
import { DecideControl } from "@/components/case/decide-control";
import { FollowButton, useFollow } from "@/components/case/follow-button";
import { RemindMe } from "@/components/case/remind-me";
import { RouteLoadError } from "@/components/error-message";
import { InboxBar } from "@/components/inbox/inbox-bar";
import { PageLoading } from "@/components/page-loading";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { type Action, bind, ESCAPE_RANK, inGroup, useActions } from "@/lib/actions";
import { stepsToList } from "@/lib/back";
import {
  caseOptions,
  closedSearch,
  closeRequirement,
  loadOrNotFound,
  myAssignmentOptions,
  submitting,
  useCaseDetail,
  validateCaseSearch,
} from "@/lib/case";
import { firstView } from "@/lib/case-list";
import { useRecordOpen } from "@/lib/opens";
import { sessionOptions } from "@/lib/session";
import { processList, useProject } from "@/lib/tables";
import { within } from "@/lib/title";

/** One case; one that does not exist, an id that is not one, and one hidden all read as not found. */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/$caseId")({
  validateSearch: validateCaseSearch,
  loader: async ({ context: { queryClient, project }, params }) => {
    // Read beside the case, the processes name its version's page and the version it may move to;
    // the page shows without them.
    void queryClient.prefetchQuery(processList(project.id));
    await loadOrNotFound([queryClient.ensureQueryData(caseOptions(project.id, params.caseId))]);
    // The reader's own submissions' Assignments, whose line opens their step, read before the page
    // shows, so it never pushes the step's asks down as it lands (ST-3).
    const detail = queryClient.getQueryData(caseOptions(project.id, params.caseId).queryKey);
    const reader = queryClient.getQueryData(sessionOptions.queryKey)?.actor.id;
    if (detail && reader)
      await Promise.all(
        submitting(detail).map((id) =>
          queryClient.ensureQueryData(myAssignmentOptions(detail, id, reader)).catch(() => {}),
        ),
      );
  },
  pendingComponent: () => (
    <Page>
      <PageLoading />
    </Page>
  ),
  notFoundComponent: () => (
    <Page title="Not found">
      <CaseNotFound projectSlug={useProject().slug} />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page title="Error">
      <RouteLoadError what="The case" error={error} level={1} />
    </Page>
  ),
  component: CasePage,
});

function CasePage() {
  const project = useProject();
  const { caseId } = Route.useParams();
  const search = Route.useSearch();
  const detail = useCaseDetail(project.id, caseId);
  const requirement = detail.evaluation.requirements.find((r) => r.id === search.requirement);
  useBackKey(project.slug);
  useRecordOpen(project.id, caseId, search.file, search.via);
  // Held by the page, so the assistant stays open as the reader moves within the case.
  const assistant = useAssistantOpen(true, caseId);
  const [reminding, setReminding] = useState(false);
  // Follow, from the header, the Comments heading, the case's menu, the palette and ⇧S (D-7).
  const follow = useFollow(detail);
  useActions(inGroup(`Case ${detail.case.number}`, [follow.action]));
  return (
    <Page
      number={detail.case.number}
      caseTitle={detail.title}
      requirement={search.tab ? undefined : requirement}
      actions={
        <>
          <RemindMe
            where={{ projectId: project.id, caseId }}
            open={reminding}
            onOpenChange={setReminding}
          />
          {/* On a phone the Comments heading and the case's menu offer it, keeping the header short. */}
          <FollowButton follow={follow} className="max-md:hidden" />
          <AskButton open={assistant.open} onClick={() => assistant.setOpen(!assistant.open)} />
          <DecideControl detail={detail} />
          <CaseActions detail={detail} onRemind={() => setReminding(true)} follow={follow} />
        </>
      }
    >
      {search.opened === "inbox" && <InboxBar detail={detail} reading={!!search.file} />}
      <WithAssistant
        scope={{ kind: "case", project_id: project.id, case_id: caseId }}
        title={`Case ${detail.case.number}`}
        open={assistant.open && assistant.available}
        onOpenChange={assistant.setOpen}
      >
        <CaseView detail={detail} follow={follow} />
      </WithAssistant>
    </Page>
  );
}

/**
 * Escape, once nothing is open over the case, goes back to the list it was opened from, to the
 * history entry the list was in, so its cursor is on the case's row again; opened by its address,
 * to the Project's cases (Linear's "Back: Esc").
 */
function useBackKey(projectSlug: string) {
  const router = useRouter();
  useActions(
    useMemo<Action[]>(
      () => [
        {
          id: "back",
          label: "Back to the list",
          key: bind("Escape"),
          rank: ESCAPE_RANK.back,
          scope: "page",
          kind: "navigate",
          run: () => {
            const steps = stepsToList(router.history.location.state);
            if (steps !== undefined) return router.history.go(steps);
            return router.navigate({
              to: "/projects/$projectSlug/cases",
              params: { projectSlug },
              search: firstView,
            });
          },
        },
      ],
      [router, projectSlug],
    ),
  );
}

/** From the Project down to the case, and to the requirement open, whose way back is the case. */
function Page({
  title,
  number,
  caseTitle,
  requirement,
  actions,
  children,
}: {
  number?: number;
  /** The document's title where the page is not the case's: "Not found", "Error". */
  title?: string;
  /** The case's title, which the document's title follows its number with, as Linear's issue. */
  caseTitle?: string;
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
      <PageHeader
        crumbs={[...casesCrumbs(project), ...caseCrumbs]}
        title={
          title !== undefined || number === undefined || caseTitle === undefined
            ? title
            : requirement
              ? within(`Case ${number} ${caseTitle}`, requirement.name)
              : `Case ${number} ${caseTitle}`
        }
        actions={actions}
      />
      {children}
    </>
  );
}
