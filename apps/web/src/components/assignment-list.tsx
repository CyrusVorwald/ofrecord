import type { AssignmentListItem } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo } from "react";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { ShowMore } from "@/components/cases/case-list";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { Overdue } from "@/components/status";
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
 * heading. Arrow keys or j and k move through the rows, and Enter opens the case at the
 * requirement.
 */
export function AssignmentList({
  rows,
  total,
  projects,
  more,
}: {
  rows: AssignmentListItem[];
  total: number;
  projects: Project[];
  more?: { loading: boolean; load: () => void } | undefined;
}) {
  const navigate = useNavigate();
  const shown = useSteadyOrder(rows, "inbox", { groupOf: overdueFirst });
  const projectOf = (row: AssignmentListItem) => projects.find((p) => p.id === row.project_id);
  const target = (row: AssignmentListItem) =>
    ({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: projectOf(row)?.slug ?? "", caseId: row.case_id },
      search: { requirement: row.requirement_id },
    }) as const;
  const { itemProps, focusFirstLoaded } = useListNavigation(
    shown.map((row) => row.id),
    (id) => {
      const row = shown.find((r) => r.id === id);
      if (row) void navigate(target(row));
    },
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
        { name: "Overdue", rows: overdue, count: overdue.length },
        {
          name: "Waiting on you",
          rows: shown.filter((row) => !row.overdue),
          count: total - overdue.length,
        },
      ]
    : [{ name: "Waiting on you", rows: shown, count: undefined }];

  return (
    <>
      {sections.map((section) => (
        <Fragment key={section.name}>
          {section.count !== undefined && section.count > 0 && (
            <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
              {section.name} <span className="tabular-nums">{section.count}</span>
            </h2>
          )}
          <ul aria-label={section.name} className="flex flex-col divide-y border-b empty:hidden">
            {section.rows.map((row) => (
              <li key={row.id}>
                <Link
                  {...target(row)}
                  {...itemProps(row.id)}
                  className="flex flex-col gap-0.5 px-4 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 truncate font-medium">{row.case_title}</span>
                    <span className="shrink-0">{row.requirement_name}</span>
                  </span>
                  <span className="flex flex-wrap gap-x-1.5 text-muted-foreground">
                    {[
                      row.ask,
                      ...row.facts.map((fact) => `${fact.label}: ${fact.text}`),
                      `Case ${row.case_number}`,
                      projects.length > 1 ? projectOf(row)?.name : undefined,
                    ]
                      .filter((part) => part)
                      .map((part) => (
                        <Fragment key={part}>
                          <span>{part}</span>
                          <span aria-hidden>·</span>
                        </Fragment>
                      ))}
                    <span className={cn("whitespace-nowrap", row.overdue && "text-warning")}>
                      {row.due_sentence ?? (
                        <time dateTime={row.since}>
                          <span aria-hidden>{formatAge(row.since)}</span>
                          <span className="sr-only">Waiting since {formatDate(row.since)}</span>
                        </time>
                      )}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Fragment>
      ))}
      {more && (
        <ShowMore
          loading={more.loading}
          load={() => {
            focusFirstLoaded();
            more.load();
          }}
        />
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
