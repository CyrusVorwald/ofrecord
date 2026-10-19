import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LoadError } from "@/components/error-message";
import { MeetingView } from "@/components/meetings/meeting-view";
import { PageLoading } from "@/components/page-loading";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { caseOptions } from "@/lib/case";
import { meetingOptions } from "@/lib/meetings";
import { useProject } from "@/lib/tables";

/**
 * One meeting of a case (ADR 0018); one that does not exist, or that the reader cannot read, since
 * it is about a case they cannot read, is not found.
 */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/cases/$caseId_/meetings/$meetingId",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    try {
      await Promise.all([
        queryClient.ensureQueryData(caseOptions(project.id, params.caseId)),
        queryClient.ensureQueryData(
          meetingOptions({ project_id: project.id, meeting_id: params.meetingId }),
        ),
      ]);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
        throw notFound();
      }
      throw error;
    }
  },
  pendingComponent: () => (
    <Frame>
      <PageLoading />
    </Frame>
  ),
  notFoundComponent: () => (
    <Frame>
      <p className="px-4 py-6 text-sm text-muted-foreground md:px-8">
        This meeting does not exist.
      </p>
    </Frame>
  ),
  errorComponent: ({ error }) => (
    <Frame>
      <LoadError what="The meeting" error={error} level={1} />
    </Frame>
  ),
  component: function MeetingPage() {
    const project = useProject();
    const { meetingId } = Route.useParams();
    return (
      <Frame>
        <MeetingView at={{ project_id: project.id, meeting_id: meetingId }} />
      </Frame>
    );
  },
});

/** From the Project down to the case, then the meeting, whose way back is the case's meetings. */
function Frame({ children }: { children: ReactNode }) {
  const project = useProject();
  const { caseId, meetingId } = Route.useParams();
  const number = useQuery({ ...caseOptions(project.id, caseId), enabled: false }).data?.case.number;
  const title = useQuery({
    ...meetingOptions({ project_id: project.id, meeting_id: meetingId }),
    enabled: false,
  }).data?.title;
  return (
    <>
      <PageHeader
        crumbs={[
          ...casesCrumbs(project),
          {
            label: number === undefined ? "Case" : `Case ${number}`,
            link: (
              <Link
                to="/projects/$projectSlug/cases/$caseId"
                params={{ projectSlug: project.slug, caseId }}
                search={{ tab: "meetings" }}
              />
            ),
          },
          { label: title ?? "Meeting" },
        ]}
      />
      {children}
    </>
  );
}
