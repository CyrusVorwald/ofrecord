import type { AssignmentListItem } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useMemo } from "react";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { ShowMore } from "@/components/cases/case-list";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { Overdue } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { CaseSearch } from "@/lib/case";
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
  more?: More;
}) {
  const shown = useSteadyOrder(rows, "inbox", { groupOf: overdueFirst });
  const projectOf = (row: AssignmentListItem) => projects.find((p) => p.id === row.project_id);
  const target = (row: AssignmentListItem) =>
    ({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: projectOf(row)?.slug ?? "", caseId: row.case_id },
      search: { requirement: row.requirement_id },
    }) as const;
  const { navigate, link, showMore } = useWorkList(shown, (row) => row.id, target, more);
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
        <WorkSection key={section.name} name={section.name} count={section.count}>
          {section.rows.map((row) => (
            <WorkRow
              key={row.id}
              link={link(row)}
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
      {showMore}
    </>
  );
}

/** A list read page by page, as TanStack Query's infinite query answers it. */
export type More = {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
};

type WorkTarget = {
  to: "/projects/$projectSlug/cases/$caseId";
  params: { projectSlug: string; caseId: string };
  search: CaseSearch;
};

/**
 * One of My work's lists: arrow keys or j and k move through its rows, Enter opens one, and Show
 * more leaves focus on the first row it reads.
 */
export function useWorkList<T>(
  rows: T[],
  idOf: (row: T) => string,
  target: (row: T) => WorkTarget,
  more: More | undefined,
) {
  const navigate = useNavigate();
  const { itemProps, focusFirstLoaded } = useListNavigation(rows.map(idOf), (id) => {
    const row = rows.find((r) => idOf(r) === id);
    if (row) void navigate(target(row));
  });
  const load = () => {
    focusFirstLoaded();
    void more?.fetchNextPage();
  };
  const showMore = more?.hasNextPage && <ShowMore loading={more.isFetchingNextPage} load={load} />;
  return { navigate, link: (row: T) => ({ ...target(row), ...itemProps(idOf(row)) }), showMore };
}

/** A section of My work: its heading with how many when it says, then its rows. */
export function WorkSection({
  name,
  count,
  children,
}: {
  name: string;
  count?: number | undefined;
  children: ReactNode;
}) {
  return (
    <>
      {count !== undefined && count > 0 && (
        <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
          {name} <span className="tabular-nums">{count}</span>
        </h2>
      )}
      <ul aria-label={name} className="flex flex-col divide-y border-b empty:hidden">
        {children}
      </ul>
    </>
  );
}

/** A row of My work: the title and beside it what it is about, then its parts, each before a dot, and when. */
export function WorkRow({
  link,
  title,
  aside,
  parts,
  when,
}: {
  link: WorkTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  title: string;
  aside?: string | null;
  parts: (string | null | undefined)[];
  when: ReactNode;
}) {
  return (
    <li>
      <Link
        {...link}
        className="flex flex-col gap-0.5 px-4 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium">{title}</span>
          {aside && <span className="shrink-0">{aside}</span>}
        </span>
        <span className="flex flex-wrap gap-x-1.5 text-muted-foreground">
          {parts
            .filter((part) => part)
            .map((part) => (
              <Fragment key={part}>
                <span>{part}</span>
                <span aria-hidden>·</span>
              </Fragment>
            ))}
          {when}
        </span>
      </Link>
    </li>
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
