import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { useMemo } from "react";
import { CaseNumber } from "@/components/case-number";
import {
  ListGroup,
  ListRow,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
} from "@/components/list-rows";
import {
  type DraftSummary,
  draftLabel,
  draftLink,
  openDrafts,
  subjectName,
} from "@/lib/act-drafts";
import { formatAge } from "@/lib/format";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { projectList } from "@/lib/tables";

/**
 * My work's Drafts (DECISIONS.md, where Drafts show): what an outside client or the assistant
 * prepared for the reader to send, above what waits on them, drawn as My work's own two-line rows
 * with no control at rest or under the pointer, and shown only while there is one. Each row names
 * what it acts on first, a case by its Project's key, number, and title as every other row does,
 * and a decision opens in its case's own decision panel.
 */
export function DraftsGroup() {
  const drafts = useQuery(openDrafts).data?.items ?? [];
  const projects = useQuery(projectList).data?.items;
  const keyed = useMemo(() => projectKeys(projects ?? []), [projects]);
  if (drafts.length === 0) return null;
  return (
    <section aria-label="Drafts" className="shrink-0">
      <ListGroup name="Drafts" titled count={drafts.length} layout="inset">
        {drafts.map((d) => (
          <DraftRow
            key={d.id}
            draft={d}
            project={d.project_id ? keyed.get(d.project_id) : undefined}
          />
        ))}
      </ListGroup>
    </section>
  );
}

/** One Draft: what it acts on, then what sending it does and who drafted it, in words, and its age. */
function DraftRow({ draft, project }: { draft: DraftSummary; project: ProjectKey | undefined }) {
  const { subject } = draft;
  return (
    <li className="flex flex-col">
      <ListRow render={<Link {...draftLink(draft)} />}>
        <SparklesIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 self-start text-muted-foreground"
        />
        <RowContent>
          <RowTitle>
            {subject?.case_number != null && (
              <CaseNumber
                number={subject.case_number}
                project={project}
                className="text-muted-foreground"
              />
            )}
            <span data-row-title className="min-w-0 truncate font-medium">
              {subjectName(draft)}
            </span>
          </RowTitle>
          <RowReason>
            {subject && `${draft.confirmation} · `}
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
