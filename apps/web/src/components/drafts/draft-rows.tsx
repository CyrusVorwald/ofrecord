import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import {
  ListGroup,
  ListRow,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
} from "@/components/list-rows";
import { type DraftSummary, draftLabel, openDrafts } from "@/lib/act-drafts";
import { formatAge } from "@/lib/format";

/**
 * My work's Drafts (DECISIONS.md, where Drafts show): what an outside client or the assistant
 * prepared for the reader to send, above what waits on them, drawn as My work's own two-line rows
 * with no control at rest or under the pointer, and shown only while there is one.
 */
export function DraftsGroup() {
  const drafts = useQuery(openDrafts).data?.items ?? [];
  if (drafts.length === 0) return null;
  return (
    <section aria-label="Drafts" className="shrink-0">
      <ListGroup name="Drafts" titled count={drafts.length} layout="inset">
        {drafts.map((d) => (
          <DraftRow key={d.id} draft={d} />
        ))}
      </ListGroup>
    </section>
  );
}

/** One Draft: what sending it does, then who drafted it, in words, and its age. */
function DraftRow({ draft }: { draft: DraftSummary }) {
  return (
    <li className="flex flex-col">
      <ListRow render={<Link to="/drafts/$draftId" params={{ draftId: draft.id }} />}>
        <SparklesIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 self-start text-muted-foreground"
        />
        <RowContent>
          <RowTitle>
            <span className="truncate">{draft.confirmation}</span>
          </RowTitle>
          <RowReason>
            {draftLabel(draft)}
            {draft.status === "stale" && " · The case changed since"}
          </RowReason>
        </RowContent>
        <RowEnds>
          <span className="text-muted-foreground tabular-nums">{formatAge(draft.created_at)}</span>
        </RowEnds>
      </ListRow>
    </li>
  );
}
