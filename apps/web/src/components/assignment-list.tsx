import type { AssignmentListItem, UnreadCaseRow } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { ClaimButton } from "@/components/case/claim-button";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { rowLink } from "@/components/tab-link";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { CaseSearch } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { formatAge, formatDate } from "@/lib/format";
import { type Project, projectList, useActorNames } from "@/lib/tables";

const overdueFirst = (row: AssignmentListItem) => (row.overdue ? "overdue" : "waiting");

/**
 * What waits on the reader, to choose what to open first: each row the case's title and the
 * requirement, then what it asks, the case's lead facts, its number, its Project when the reader
 * sees several, and its deadline or how long it has waited. Anything overdue leads under its own
 * heading. The cases with `comments` the reader has not read follow. Arrow keys or j and k move
 * through the rows of both as one list, Enter opens a row, and each Show more leaves focus on the
 * first row it reads. Take on a pool's row, reached by Tab from it, announces whom the case waits on.
 */
export function AssignmentList({
  rows,
  more,
  comments,
}: {
  rows: AssignmentListItem[];
  more?: Pages;
  comments?: { rows: UnreadCaseRow[]; total: number; more?: Pages };
}) {
  const projects = useSuspenseQuery(projectList).data.items;
  const nameOf = useActorNames();
  const shown = useSteadyOrder(rows, "inbox", { groupOf: overdueFirst });
  const target = (row: AssignmentListItem) =>
    caseTarget(projects, row, { requirement: row.requirement_id });
  const navigate = useNavigate();
  const [announcement, setAnnouncement] = useState("");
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
                // A delegator's row the reader may decide for them (2) says whose it is first.
                row.on_behalf_of && `For ${nameOf(row.on_behalf_of) ?? "Unknown"}`,
                row.ask,
                ...row.facts.map((fact) => `${fact.label}: ${fact.text}`),
                `Case ${row.case_number}`,
                projects.length > 1 ? projectOf(projects, row)?.name : undefined,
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
              action={
                row.claimable && (
                  <ClaimButton
                    projectId={row.project_id}
                    caseId={row.case_id}
                    requirementId={row.requirement_id}
                    tabIndex={itemProps(row.id).tabIndex}
                    onDone={(result) => {
                      setAnnouncement(result.evaluation.headline ?? "");
                      focusFirstLoaded();
                    }}
                  />
                )
              }
            />
          ))}
        </WorkSection>
      ))}
      <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
      <p role="status" className="sr-only">
        {announcement}
      </p>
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

/** My work's Comments, its rows in the list `item` gives them a place in. */
function UnreadCases({
  rows,
  total,
  projects,
  more,
  item,
  onMore,
}: {
  rows: UnreadCaseRow[];
  total: number;
  projects: Project[];
  more?: Pages | undefined;
  item: ReturnType<typeof useListNavigation>["itemProps"];
  onMore: () => void;
}) {
  const nameOf = useActorNames();
  const target = (row: UnreadCaseRow) => caseTarget(projects, row, { tab: "history" });
  const navigate = useNavigate();
  usePaletteGroups(
    useMemo(
      () => [
        {
          value: "Comments",
          items: rows.map((row) => ({
            value: `comments:${row.case_id}`,
            label: `Comments on Case ${row.number}`,
            detail: row.title,
            keywords: ["unread", "comment", row.title],
            run: () => navigate(target(row)),
          })),
        },
      ],
      [rows, projects, navigate],
    ),
  );
  if (rows.length === 0) return null;
  return (
    <>
      <WorkSection name="Comments" titled count={total}>
        {rows.map((row) => (
          <WorkRow
            key={row.case_id}
            link={{ ...target(row), ...item(row.case_id) }}
            title={row.title}
            parts={[
              `Case ${row.number}`,
              projects.length > 1 ? projectOf(projects, row)?.name : undefined,
              `${row.unread} unread`,
              `last by ${nameOf(row.last_author_actor_id) ?? "Unknown"}`,
            ]}
            when={
              <time dateTime={row.last_comment_at} className="whitespace-nowrap">
                <span aria-hidden>{formatAge(row.last_comment_at)}</span>
                <span className="sr-only">on {formatDate(row.last_comment_at)}</span>
              </time>
            }
          />
        ))}
      </WorkSection>
      <ShowMore pages={more} onMore={onMore} variant="ghost" />
    </>
  );
}

type WorkTarget = {
  to: "/projects/$projectSlug/cases/$caseId";
  params: { projectSlug: string; caseId: string };
  search: CaseSearch;
};

type CaseRow = { project_id: string; case_id: string };
const projectOf = (projects: Project[], row: CaseRow) =>
  projects.find((p) => p.id === row.project_id);
const caseTarget = (projects: Project[], row: CaseRow, search: CaseSearch): WorkTarget => ({
  to: "/projects/$projectSlug/cases/$caseId",
  params: { projectSlug: projectOf(projects, row)?.slug ?? "", caseId: row.case_id },
  search,
});

/** A section of My work: its heading when `titled`, with how many when `count` says, then its rows. */
function WorkSection({
  name,
  titled,
  count,
  children,
}: {
  name: string;
  titled: boolean;
  count?: number | undefined;
  children: ReactNode;
}) {
  return (
    <>
      {titled && (
        <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
          {name}
          {count !== undefined && (
            <>
              {" "}
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </h2>
      )}
      <ul aria-label={name} className="flex flex-col divide-y border-b empty:hidden">
        {children}
      </ul>
    </>
  );
}

/** A row of My work: the title and what it is about, its parts each before a dot, when, and `action`. */
function WorkRow({
  link,
  title,
  aside,
  parts,
  when,
  action,
}: {
  link: WorkTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  title: string;
  aside?: string | null;
  parts: (string | null | undefined)[];
  when: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className={action ? "flex items-center gap-2 pr-4" : undefined}>
      <Link {...link} className={cn(rowLink, "flex min-w-0 flex-1 flex-col gap-0.5 text-sm")}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium">{title}</span>
          {aside && <span className="shrink-0">{aside}</span>}
        </span>
        <span className="flex flex-wrap gap-x-1.5 text-muted-foreground">
          {parts
            .filter((part) => part)
            .map((part) => (
              // One item with its dot, so a wrapped part never leaves the dot to start a line.
              <span key={part}>
                {part} <span aria-hidden>·</span>
              </span>
            ))}
          {when}
        </span>
      </Link>
      {action}
    </li>
  );
}
