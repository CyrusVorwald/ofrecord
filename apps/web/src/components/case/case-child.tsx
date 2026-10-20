import { useQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { type CaseSearch, caseOptions } from "@/lib/case";
import { useProject } from "@/lib/tables";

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

export function CaseChildHeader({
  caseId,
  tab,
  label,
}: {
  caseId: string;
  tab: NonNullable<CaseSearch["tab"]>;
  label: string;
}) {
  const project = useProject();
  const number = useQuery({ ...caseOptions(project.id, caseId), enabled: false }).data?.case.number;
  return (
    <PageHeader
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
