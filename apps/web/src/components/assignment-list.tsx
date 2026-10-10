import type { AssignmentListItem, UnreadCaseRow } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { ClaimButton } from "@/components/case/claim-button";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import {
  DueCell,
  groupRuns,
  ListGroup,
  ListSkeleton,
  RowAge,
  rowLine,
  UnreadMark,
} from "@/components/list-rows";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { CaseSearch } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { type Project, projectList, useActorNames } from "@/lib/tables";
import { selectionOf, type WorkSearch } from "@/lib/work";

type Deadline = "overdue" | "soon" | "later";
const deadlineNames: Record<Deadline, string> = {
  overdue: "Overdue",
  soon: "Due soon",
  later: "Later",
};
/** Which of My work's groups an assignment falls in, by the server's `overdue` and `due_soon`. */
const deadlineOf = (row: AssignmentListItem): Deadline => {
  if (row.overdue) return "overdue";
  return row.due_soon ? "soon" : "later";
};

/** My work's assignments in the order shown, its groups' order, kept as they are read again. */
export function useInboxOrder(rows: AssignmentListItem[]) {
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  return useSteadyOrder(rows, "inbox", { groupOf: deadlineOf, memory: `inbox@${entry}` });
}

/** The id of My work's row for an assignment, or for a case under Comments. */
export const workRowId = (id: string) => `work-${id}`;

/**
 * From 1280 px, the row chosen to show beside the list: a row's link chooses it in place of the
 * address; `selected` is the chosen row's id, `onMove` hears each key that moves the cursor, and
 * `onOpen` each Enter.
 */
export interface Selection {
  selected: string | undefined;
  onMove: (id: string) => void;
  onOpen: (id: string) => void;
}

/**
 * What waits on the reader, `rows` in the order shown, to choose what to open first, under "Waiting
 * on you": each row the comments on the case they have not read, the case's number, its title and
 * its Project when the reader sees several, what the requirement asks, the case's first fact, the
 * deadline, and how long it has waited. Overdue, Due soon, and Later each lead under a heading when
 * more than one is present. The cases with `comments` the reader has not read and nothing waiting
 * on them follow. Arrow keys or j and k move through the rows of both as one list, Enter opens a
 * row, and each Show more leaves focus on the first row it reads. With a `selection`, an
 * assignment's row chooses it rather than opening its case. A delegator's row the reader may decide
 * for them (2) names whose it is beside the title; Take on a pool's row, reached by Tab from it,
 * announces whom the case waits on.
 */
export function AssignmentList({
  rows: shown,
  more,
  comments,
  selection,
}: {
  rows: AssignmentListItem[];
  more?: Pages | undefined;
  comments?: { rows: UnreadCaseRow[]; total: number; more?: Pages };
  selection?: Selection | undefined;
}) {
  const projects = useSuspenseQuery(projectList).data.items;
  const nameOf = useActorNames();
  const [announcement, setAnnouncement] = useState("");
  const target = (row: AssignmentListItem): RowTarget =>
    selection
      ? { to: ".", search: selectionOf(row), replace: true, resetScroll: false }
      : caseTarget(projects, row, { requirement: row.requirement_id });
  const navigate = useNavigate();
  const { itemProps, focusFirstLoaded } = useListNavigation(
    [...shown.map((row) => row.id), ...(comments?.rows.map((row) => row.case_id) ?? [])],
    selection?.onOpen,
    more?.isFetchingNextPage || comments?.more?.isFetchingNextPage,
    { primary: true, onMove: selection?.onMove, at: selection?.selected },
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
              ...(row.unread_comments > 0 ? ["unread"] : []),
            ],
            run: async () => {
              await navigate(caseTarget(projects, row, { requirement: row.requirement_id }));
              focusShown(document.getElementById(REQUIREMENT_HEADING));
            },
          })),
        },
      ],
      [shown, projects, navigate],
    ),
  );
  const groups = groupRuns(shown, deadlineOf);
  const unreadOn = firstOfEachCase(shown);

  return (
    <>
      {(shown.length > 0 || more?.hasNextPage) && (
        <section aria-label="Waiting on you">
          {groups.map((group) => (
            <ListGroup
              key={group.key}
              name={deadlineNames[group.key as Deadline]}
              titled={groups.length > 1}
            >
              {group.rows.map((row) => {
                const fact = row.facts[0];
                return (
                  <WorkRow
                    key={row.id}
                    id={workRowId(row.id)}
                    link={{ ...target(row), ...itemProps(row.id) }}
                    unread={unreadOn.has(row.id) ? row.unread_comments : 0}
                    number={row.case_number}
                    title={row.case_title}
                    project={projectName(projects, row)}
                    onBehalfOf={
                      row.on_behalf_of ? `For ${nameOf(row.on_behalf_of) ?? "Unknown"}` : undefined
                    }
                    ask={row.ask ?? row.requirement_name}
                    fact={
                      fact && (
                        <>
                          <span className="sr-only">{fact.label}: </span>
                          {fact.text}
                        </>
                      )
                    }
                    due={
                      <DueCell
                        overdue={row.overdue}
                        dueAt={row.due_at}
                        sentence={row.due_sentence}
                        className={cells.due}
                      />
                    }
                    age={<RowAge at={row.since} label="Waiting since" className={cells.age} />}
                    action={
                      row.claimable && (
                        <ClaimButton
                          projectId={row.project_id}
                          caseId={row.case_id}
                          requirementId={row.requirement_id}
                          tabIndex={itemProps(row.id).tabIndex}
                          size="sm"
                          className={onTheRow}
                          onDone={(result) => {
                            setAnnouncement(result.evaluation.headline ?? "");
                            focusFirstLoaded();
                          }}
                        />
                      )
                    }
                  />
                );
              })}
            </ListGroup>
          ))}
          <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
        </section>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {comments && (
        <UnreadCases {...comments} projects={projects} item={itemProps} onMore={focusFirstLoaded} />
      )}
    </>
  );
}

/** The assignments that carry their case's unread comments: the first shown of each case. */
function firstOfEachCase(rows: AssignmentListItem[]) {
  const seen = new Set<string>();
  const first = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.case_id)) continue;
    seen.add(row.case_id);
    first.add(row.id);
  }
  return first;
}

export function AssignmentListSkeleton() {
  return <ListSkeleton columns={["number", "title", "wide", "age"]} />;
}

/** My work's Comments, the cases nothing waits on the reader for, its rows in the list `item` gives them a place in. */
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
      <ListGroup name="Comments" titled count={total}>
        {rows.map((row) => (
          <WorkRow
            key={row.case_id}
            id={workRowId(row.case_id)}
            link={{ ...target(row), ...item(row.case_id) }}
            unread={row.unread}
            number={row.number}
            title={row.title}
            project={projectName(projects, row)}
            ask={`last by ${nameOf(row.last_author_actor_id) ?? "Unknown"}`}
            due={<span className={cells.due} />}
            age={<RowAge at={row.last_comment_at} label="on" className={cells.age} />}
          />
        ))}
      </ListGroup>
      <ShowMore pages={more} onMore={onMore} variant="ghost" />
    </>
  );
}

type WorkTarget = {
  to: "/projects/$projectSlug/cases/$caseId";
  params: { projectSlug: string; caseId: string };
  search: CaseSearch;
};
/** A row's link: to its case, or, beside the list, choosing it in place. */
type RowTarget = WorkTarget | { to: "."; search: WorkSearch; replace: true; resetScroll: false };

type CaseRow = { project_id: string; case_id: string };
const projectOf = (projects: Project[], row: CaseRow) =>
  projects.find((p) => p.id === row.project_id);
/** The row's Project by name, when the reader sees several. */
const projectName = (projects: Project[], row: CaseRow) =>
  projects.length > 1 ? projectOf(projects, row)?.name : undefined;
const caseTarget = (projects: Project[], row: CaseRow, search: CaseSearch): WorkTarget => ({
  to: "/projects/$projectSlug/cases/$caseId",
  params: { projectSlug: projectOf(projects, row)?.slug ?? "", caseId: row.case_id },
  search,
});

/**
 * The columns' places: from 768 px in one line, as the row lists them; on a phone, two lines, the
 * mark, the title, the deadline, and the age first, then the case's number and what it asks.
 */
const cells = {
  mark: "max-md:order-1 max-md:empty:hidden md:w-8",
  number: "w-20 shrink-0 text-muted-foreground tabular-nums max-md:order-5 max-md:w-auto",
  title: "flex min-w-0 flex-1 items-baseline gap-2 max-md:order-2",
  ask: "min-w-0 truncate text-muted-foreground max-md:order-6 max-md:flex-1 md:w-48 md:shrink-0 md:@max-2xl:hidden",
  fact: "w-28 shrink-0 truncate text-right text-muted-foreground tabular-nums max-md:hidden @max-3xl:hidden",
  due: "w-24 max-md:order-3 max-md:w-auto max-md:empty:hidden",
  age: "w-8 text-right max-md:order-4 max-md:w-auto md:group-hover/row:opacity-0 md:group-focus-within/row:opacity-0 md:group-data-active/row:opacity-0",
  /** From 768 px over the row's right end, taking none of its width; on a phone, after its link. */
  action: "md:absolute md:inset-y-0 md:right-4 md:flex md:items-center",
};

/**
 * A row's action, from 768 px seen only on the row the keys are on, under the pointer, or holding
 * focus, over the row's age, which gives way to it; on a phone, with no pointer or keys to say
 * which, on every row. It stays in the page for a screen reader and for Tab, which shows it.
 */
const onTheRow =
  "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 group-data-active/row:opacity-100 max-md:opacity-100";

/** A row of My work, its columns in `cells`' places, then `action` over its link's right end. */
function WorkRow({
  id,
  link,
  unread,
  number,
  title,
  project,
  onBehalfOf,
  ask,
  fact,
  due,
  age,
  action,
}: {
  id: string;
  link: RowTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  unread: number;
  number: number;
  title: string;
  project?: string | undefined;
  /** Whose the row is, on a delegator's (2). */
  onBehalfOf?: string | undefined;
  ask: string;
  fact?: ReactNode;
  due: ReactNode;
  age: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li
      data-active={link["data-active"]}
      className={
        action
          ? "group/row relative max-md:flex max-md:items-center max-md:gap-2 max-md:pr-4"
          : undefined
      }
    >
      <Link
        {...link}
        id={id}
        className={cn(
          rowLine,
          "@container min-w-0 flex-1 flex-wrap gap-y-0.5 group-hover/row:bg-muted/50 max-md:gap-x-2 md:flex-nowrap",
        )}
      >
        <UnreadMark count={unread} className={cells.mark} />
        <span className={cells.number}>
          Case {number}
          <span aria-hidden className="md:hidden">
            {" "}
            ·
          </span>
        </span>
        <span className={cells.title}>
          <span className="min-w-0 truncate font-medium">{title}</span>
          {onBehalfOf && <span className="shrink-0 font-medium">{onBehalfOf}</span>}
          {project && <span className="shrink-0 text-muted-foreground">{project}</span>}
        </span>
        <span className={cells.ask}>{ask}</span>
        <span className={cells.fact}>{fact}</span>
        {due}
        {age}
        {/* On a phone, the end of the first line. */}
        <span aria-hidden className="order-4 basis-full md:hidden" />
      </Link>
      {action && <div className={cells.action}>{action}</div>}
    </li>
  );
}
