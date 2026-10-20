import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { textLink } from "@/components/tab-link";
import { useAssistantAvailable } from "@/lib/assistant";
import { briefOptions } from "@/lib/brief";
import { caseOptions } from "@/lib/case";
import { outlinesOf } from "@/lib/pages";
import { useWrite } from "@/lib/writes";

/**
 * Minutes of a meeting (ADR 0018, section 8; ADR 0016, section 7): the assistant fills the case
 * Process's minutes Outline from the meeting's transcript and the case, as the reader's Draft of a
 * page; the chair reviews and sends it, then freezes the page, which records the minutes as sent.
 * Drafting waits for the server.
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
  const make = useWrite("draft-case-brief", { invalidates: [query.queryKey] });
  const [error, setError] = useState<string | null>(null);
  if (available !== true || !outline) return null;
  const draft = brief?.draft;
  const run = async () => {
    setError(null);
    try {
      await make.mutateAsync({ ...at, outline_id: outline.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    }
  };
  return (
    <section aria-label="Minutes" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="min-w-0 flex-1 text-muted-foreground" role="status">
        {make.isPending
          ? "Drafting the minutes. The assistant is reading the transcript."
          : draft
            ? `${outline.name}, drafted by the assistant for you.`
            : `Draft the ${outline.name.toLowerCase()} from the transcript and the case.`}
      </span>
      {draft?.status === "open" && (
        <Link to="/drafts/$draftId" params={{ draftId: draft.id }} className={textLink}>
          Review and send
        </Link>
      )}
      {draft?.status === "sent" && draft.page_id && projectSlug && (
        <Link
          to="/projects/$projectSlug/cases/$caseId/pages/$pageId"
          params={{ projectSlug, caseId, pageId: draft.page_id }}
          search={{}}
          className={textLink}
        >
          Open the minutes to freeze them
        </Link>
      )}
      <Button size="sm" variant="ghost" touch disabled={make.isPending} onClick={() => void run()}>
        {make.isPending ? "Drafting" : draft ? "Draft again" : "Draft minutes"}
      </Button>
      {error && (
        <p role="alert" className="w-full text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
