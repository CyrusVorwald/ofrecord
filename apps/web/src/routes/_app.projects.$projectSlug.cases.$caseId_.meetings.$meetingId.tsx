import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CaseChildFrame } from "@/components/case/case-child";
import { RouteLoadError } from "@/components/error-message";
import { MeetingView } from "@/components/meetings/meeting-view";
import { PageLoading } from "@/components/page-loading";
import { caseOptions, loadOrNotFound } from "@/lib/case";
import { meetingOptions } from "@/lib/meetings";
import { optionalString } from "@/lib/search-params";
import { useProject } from "@/lib/tables";

/**
 * One meeting of a case (ADR 0018); one that does not exist, or that the reader cannot read, since
 * it is about a case they cannot read, is not found.
 */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/cases/$caseId_/meetings/$meetingId",
)({
  // The transcript segment a citation opened the meeting at (wave 6, slice E).
  validateSearch: (search: Record<string, unknown>): { segment?: string } =>
    optionalString(search, "segment"),
  loader: async ({ context: { queryClient, project }, params }) => {
    await loadOrNotFound([
      queryClient.ensureQueryData(caseOptions(project.id, params.caseId)),
      queryClient.ensureQueryData(
        meetingOptions({ project_id: project.id, meeting_id: params.meetingId }),
      ),
    ]);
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
      <RouteLoadError what="The meeting" error={error} level={1} />
    </Frame>
  ),
  component: function MeetingPage() {
    const project = useProject();
    const { meetingId } = Route.useParams();
    const { segment } = Route.useSearch();
    return (
      <Frame>
        <MeetingView at={{ project_id: project.id, meeting_id: meetingId }} focus={segment} />
      </Frame>
    );
  },
});

/** From the Project down to the case, then the meeting, whose way back is the case's meetings. */
function Frame({ children }: { children: ReactNode }) {
  const project = useProject();
  const { caseId, meetingId } = Route.useParams();
  const title = useQuery({
    ...meetingOptions({ project_id: project.id, meeting_id: meetingId }),
    enabled: false,
  }).data?.title;
  return (
    <CaseChildFrame caseId={caseId} tab="context" label={title ?? "Meeting"}>
      {children}
    </CaseChildFrame>
  );
}
