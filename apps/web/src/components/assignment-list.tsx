import type { AssignmentListItem, UnreadCaseRow } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { UnreadCases, WorkRow, WorkSection } from "@/components/unread-cases";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { focusShown } from "@/lib/focus";
import { formatAge, formatDate } from "@/lib/format";
import type { Project } from "@/lib/tables";

const overdueFirst = (row: AssignmentListItem) => (row.overdue ? "overdue" : "waiting");

/**
 * What waits on the reader, to choose what to open first: each row the case's title and the
 * requirement, then what it asks, the case's lead facts, its number, its Project when the reader
 * sees several, and its deadline or how long it has waited. Anything overdue leads under its own
 * heading. The cases with `comments` the reader has not read follow. Arrow keys or j and k move
 * through the rows of both as one list, Enter opens a row, and each Show more leaves focus on the
 * first row it reads.
 */
export function AssignmentList({
  rows,
  projects,
  more,
  comments,
}: {
  rows: AssignmentListItem[];
  projects: Project[];
  more?: Pages;
  comments?: { rows: UnreadCaseRow[]; total: number; more?: Pages };
}) {
  const shown = useSteadyOrder(rows, "inbox", { groupOf: overdueFirst });
  const projectOf = (row: AssignmentListItem) => projects.find((p) => p.id === row.project_id);
  const target = (row: AssignmentListItem) =>
    ({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: projectOf(row)?.slug ?? "", caseId: row.case_id },
      search: { requirement: row.requirement_id },
    }) as const;
  const navigate = useNavigate();
  const { itemProps, focusFirstLoaded } = useListNavigation(
    [...shown.map((row) => row.id), ...(comments?.rows.map((row) => row.case_id) ?? [])],
    undefined,
    more?.isFetchingNextPage || comments?.more?.isFetchingNextPage,
  );
  usePaletteGroups(
    useMemo(
      () => [
        {
          value: "Waiting on you",
          items: shown.map((row) => ({
            value: row.id,
            label: row.case_title,
            detail: row.requirement_name,
            marks: row.overdue ? <Overdue /> : undefined,
            keywords: [
              row.ask ?? "",
              `Case ${row.case_number}`,
              ...row.facts.map((fact) => fact.text),
            ],
            run: async () => {
              await navigate(target(row));
              focusShown(document.getElementById(REQUIREMENT_HEADING));
            },
          })),
        },
      ],
      [shown, projects, navigate],
    ),
  );
  const overdue = shown.filter((row) => row.overdue);
  const sections = overdue.length
    ? [
        { name: "Overdue", rows: overdue },
        { name: "Waiting on you", rows: shown.filter((row) => !row.overdue) },
      ]
    : [{ name: "Waiting on you", rows: shown }];

  return (
    <>
      {sections.map((section) => (
        <WorkSection
          key={section.name}
          name={section.name}
          titled={overdue.length > 0 && section.rows.length > 0}
        >
          {section.rows.map((row) => (
            <WorkRow
              key={row.id}
              link={{ ...target(row), ...itemProps(row.id) }}
              title={row.case_title}
              aside={row.requirement_name}
              parts={[
                row.ask,
                ...row.facts.map((fact) => `${fact.label}: ${fact.text}`),
                `Case ${row.case_number}`,
                projects.length > 1 ? projectOf(row)?.name : undefined,
              ]}
              when={
                <span className={cn("whitespace-nowrap", row.overdue && "text-warning")}>
                  {row.due_sentence ?? (
                    <time dateTime={row.since}>
                      <span aria-hidden>{formatAge(row.since)}</span>
                      <span className="sr-only">Waiting since {formatDate(row.since)}</span>
                    </time>
                  )}
                </span>
              }
            />
          ))}
        </WorkSection>
      ))}
      <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
      {comments && (
        <UnreadCases {...comments} projects={projects} item={itemProps} onMore={focusFirstLoaded} />
      )}
    </>
  );
}

export function AssignmentListSkeleton() {
  return (
    <ul aria-busy="true" className="flex flex-col divide-y border-b">
      {[0, 1, 2, 3].map((n) => (
        <li key={n} className="flex flex-col gap-1.5 px-4 py-2.5">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </li>
      ))}
    </ul>
  );
}
