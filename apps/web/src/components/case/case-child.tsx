import { useQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AskButton, useAssistantOpen, WithAssistant } from "@/components/assistant/assistant-panel";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { type CaseSearch, caseOptions } from "@/lib/case";
import { useProject } from "@/lib/tables";
import { within } from "@/lib/title";

/**
 * What a page under a case shares, a page or a meeting: its loader's reads, one the reader cannot
 * read or that is not there answering not found; and its header, from the Project down to the
 * case, whose way back opens the case at the tab it came from.
 */
export async function loadOrNotFound(reads: Promise<unknown>[]): Promise<void> {
  try {
    await Promise.all(reads);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      throw notFound();
    }
    throw error;
  }
}

/**
 * A page under a case, a meeting or a page, framed as the case is: its header, with Ask, and the
 * assistant's pane beside it about the case, kept open as the reader moves within the case
 * (docs/client-architecture.md, The assistant), as Granola's chat sits on every note.
 */
export function CaseChildFrame({
  caseId,
  tab,
  label,
  children,
}: {
  caseId: string;
  tab: NonNullable<CaseSearch["tab"]>;
  label: string;
  children: ReactNode;
}) {
  const project = useProject();
  const number = useQuery({ ...caseOptions(project.id, caseId), enabled: false }).data?.case.number;
  const assistant = useAssistantOpen(true, caseId);
  return (
    <>
      <CaseChildHeader
        caseId={caseId}
        number={number}
        tab={tab}
        label={label}
        actions={
          <AskButton open={assistant.open} onClick={() => assistant.setOpen(!assistant.open)} />
        }
      />
      <WithAssistant
        scope={{ kind: "case", project_id: project.id, case_id: caseId }}
        title={number === undefined ? "the case" : `Case ${number}`}
        open={assistant.open && assistant.available}
        onOpenChange={assistant.setOpen}
      >
        {children}
      </WithAssistant>
    </>
  );
}

function CaseChildHeader({
  caseId,
  number,
  tab,
  label,
  actions,
}: {
  caseId: string;
  number: number | undefined;
  tab: NonNullable<CaseSearch["tab"]>;
  label: string;
  actions: ReactNode;
}) {
  const project = useProject();
  return (
    <PageHeader
      actions={actions}
      title={number === undefined ? label : within(`Case ${number}`, label)}
      crumbs={[
        ...casesCrumbs(project),
        {
          label: number === undefined ? "Case" : `Case ${number}`,
          link: (
            <Link
              to="/projects/$projectSlug/cases/$caseId"
              params={{ projectSlug: project.slug, caseId }}
              search={{ tab }}
            />
          ),
        },
        { label },
      ]}
    />
  );
}
