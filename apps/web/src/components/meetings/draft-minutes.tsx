import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Writing } from "@/components/case/case-brief";
import { ErrorMessage } from "@/components/error-message";
import { textLink } from "@/components/tab-link";
import { useAssistantAvailable } from "@/lib/assistant";
import { briefOptions, useBriefStream } from "@/lib/brief";
import { caseOptions } from "@/lib/case";
import { outlinesOf } from "@/lib/pages";

/** What the minutes' line says: drafting, drafted, or what Draft minutes does. */
const minutesStatus = (name: string, drafting: boolean, drafted: boolean) => {
  if (drafting) return "Drafting the minutes. The assistant is reading the transcript.";
  if (drafted) return `${name}, drafted by the assistant for you.`;
  return `Draft the ${name.toLowerCase()} from the transcript and the case.`;
};

/**
 * Minutes of a meeting (ADR 0018, section 8; ADR 0016, section 7): the assistant fills the case
 * Process's minutes Outline from the meeting's transcript and the case, as the reader's Draft of a
 * page, written as the brief is, on the same resumable stream (`useBriefStream`); the chair reviews
 * it as the page it makes, in the page editor, sends it, then freezes the page, which records the
 * minutes as sent.
 */
export function DraftMinutes({
  projectId,
  caseId,
  meetingId,
}: {
  projectId: string;
  caseId: string;
  meetingId: string;
}) {
  const available = useAssistantAvailable();
  const { projectSlug } = useParams({ strict: false });
  const detail = useQuery(caseOptions(projectId, caseId)).data;
  const versionId = detail?.case.process_version_id ?? "";
  const outline = useQuery({
    ...outlinesOf(projectId, versionId),
    enabled: !!versionId,
  }).data?.find((o) => o.kind === "minutes");
  const at = { project_id: projectId, case_id: caseId, meeting_id: meetingId };
  const query = briefOptions({ ...at, outline_id: outline?.id ?? "" });
  const brief = useQuery({ ...query, enabled: !!outline }).data?.brief;
  const stream = useBriefStream({ ...at, outline_id: outline?.id ?? "" });
  if (available !== true || !outline) return null;
  const draft = brief?.draft;
  const drafting = stream.following !== null;
  return (
    <section aria-label="Minutes" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="min-w-0 flex-1 text-muted-foreground" role="status">
        {minutesStatus(outline.name, drafting, draft !== null && draft !== undefined)}
      </span>
      {draft && <MinutesLink draft={draft} caseId={caseId} projectSlug={projectSlug} />}
      <Button
        size="sm"
        variant="ghost"
        touch
        disabled={drafting}
        onClick={() => void stream.draft()}
      >
        {drafting ? "Drafting" : draft ? "Draft again" : "Draft minutes"}
      </Button>
      {stream.following && (
        <div className="w-full">
          <Writing text={stream.following.text} onStop={stream.stop} />
        </div>
      )}
      {stream.error && (
        <div className="w-full">
          <ErrorMessage error={stream.error} />
        </div>
      )}
    </section>
  );
}

/** Where the minutes' Draft stands: open, to review and send; sent, to open and freeze. */
function MinutesLink({
  draft,
  caseId,
  projectSlug,
}: {
  draft: { id: string; status: string; page_id: string | null };
  caseId: string;
  projectSlug: string | undefined;
}) {
  if (draft.status === "open")
    return (
      <Link to="/drafts/$draftId" params={{ draftId: draft.id }} className={textLink}>
        Review and send
      </Link>
    );
  if (draft.status !== "sent" || !draft.page_id || !projectSlug) return null;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId/pages/$pageId"
      params={{ projectSlug, caseId, pageId: draft.page_id }}
      search={{}}
      className={textLink}
    >
      Open the minutes to freeze them
    </Link>
  );
}
