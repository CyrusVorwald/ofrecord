import type { AssignmentListItem, CaseDetail, UnreadCaseRow } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { claimAction, claimKeys, OwnerSlot, useClaim } from "@/components/case/claim-button";
import { DECIDE_KEY, focusDecision } from "@/components/case/decision-panel";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { ErrorMessage } from "@/components/error-message";
import { DueCell, groupRuns, ListGroup, RowAge, rowLine, UnreadMark } from "@/components/list-rows";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { RowCheckbox, selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { type Action, inGroup, useActions } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { rowOwner } from "@/lib/owner";
import { useSession } from "@/lib/session";
import { useSnooze } from "@/lib/snooze";
import { type Project, projectList, useActorNames } from "@/lib/tables";
import { nextAfter, selectionOf, type WorkSearch } from "@/lib/work";
import { SnoozeMenu, snoozeAction, snoozeKeys } from "./work/snooze-menu";
import { WorkSelection } from "./work/work-selection";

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
/** The id of the owner control on an assignment's row. */
const ownerSlotId = (id: string) => `owner-${id}`;
/** The id of the snooze control on an assignment's row. */
const snoozeSlotId = (id: string) => `snooze-${id}`;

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
 * for them (2) names whose it is beside the title. Before the case's number, each pool's row shows
 * whose it is (2): the pool's, the reader's, or another's who took it, its menu reached by Tab from
 * the row; it and t on the current row take, Shift with T releases, and once applied whom the case
 * waits on is announced and the cursor follows the row that now asks the reader.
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
  const [announcement, setAnnouncement] = useState("");
  // The row whose snooze menu is open, by h, the palette, or its control.
  const [snoozing, setSnoozing] = useState<string | undefined>(undefined);
  const target = (row: AssignmentListItem): RowTarget =>
    selection
      ? { to: ".", search: selectionOf(row), replace: true, resetScroll: false }
      : caseTarget(projects, row, { requirement: row.requirement_id });
  const navigate = useNavigate();
  const reader = useSession().actor.id;
  // Read when an item runs, so the palette's items are not made again each time the list is drawn.
  const moveTo = useRef(selection?.onMove);
  useEffect(() => {
    moveTo.current = selection?.onMove;
  });
  // Only the assignments may be selected, to act on together; a case under Comments may not.
  const assignments = useMemo(() => new Set(shown.map((row) => row.id)), [shown]);
  const {
    itemProps,
    focusFirstLoaded,
    selection: picked,
  } = useListNavigation(
    [...shown.map((row) => row.id), ...(comments?.rows.map((row) => row.case_id) ?? [])],
    selection?.onOpen,
    more?.isFetchingNextPage || comments?.more?.isFetchingNextPage,
    {
      primary: true,
      onMove: selection?.onMove,
      at: selection?.selected,
      selectable: (id) => assignments.has(id),
    },
  );
  const openCase = async (row: AssignmentListItem) => {
    await navigate(caseTarget(projects, row, { requirement: row.requirement_id }));
    focusShown(document.getElementById(REQUIREMENT_HEADING));
  };
  useActions(
    useMemo(
      () =>
        inGroup("Waiting on you", [
          ...shown.map((row) => ({
            id: row.id,
            label: row.case_title,
            detail: row.requirement_name,
            marks: row.overdue ? <Overdue /> : undefined,
            keywords: [
              row.ask ?? "",
              `Case ${row.case_number}`,
              ...row.facts.map((fact) => fact.text),
              ...(row.unread_comments > 0 ? ["unread"] : []),
            ],
            run: () => openCase(row),
          })),
          ...shown.flatMap((row) =>
            row.overdue
              ? []
              : [
                  {
                    id: `snooze:${row.id}`,
                    label: `Snooze Case ${row.case_number}`,
                    detail: row.case_title,
                    hint: snoozeKeys.snooze,
                    keywords: ["later", "hide", "remind", row.requirement_name],
                    kind: "focus" as const,
                    // The row's snooze menu, opened on its row.
                    run: () => {
                      moveTo.current?.(row.id);
                      document.getElementById(workRowId(row.id))?.focus();
                      setSnoozing(row.id);
                    },
                  },
                ],
          ),
          ...shown.flatMap((row) => {
            const action = rowOwner(row, reader)?.action;
            if (!action) return [];
            return [
              {
                id: `${action}:${row.id}`,
                label: `${action === "take" ? "Take" : "Release"} Case ${row.case_number}`,
                detail: row.case_title,
                hint: claimKeys[action],
                keywords: ["claim", "mine", "owner", row.requirement_name],
                kind: "focus" as const,
                // The row's owner control, its menu one key away; the palette sends nothing.
                run: () => {
                  moveTo.current?.(row.id);
                  document.getElementById(workRowId(row.id))?.focus();
                  focusShown(document.getElementById(ownerSlotId(row.id)));
                },
              },
            ];
          }),
        ]),
      [shown, projects, navigate, reader],
    ),
  );
  const router = useRouter();
  /** What a row's menu offers: open it, its case, its decision, select it, and its link. */
  const rowActions = (row: AssignmentListItem): Action[] => [
    {
      id: "open",
      label: "Open",
      scope: "row",
      kind: "navigate",
      run: () => document.getElementById(workRowId(row.id))?.click(),
    },
    ...(selection
      ? [
          {
            id: "open-case",
            label: "Open in the case page",
            scope: "row" as const,
            kind: "navigate" as const,
            run: () => openCase(row),
          },
        ]
      : []),
    {
      id: "decide",
      label: `Decide on ${row.requirement_name}`,
      key: DECIDE_KEY,
      scope: "row",
      rank: 1,
      kind: "focus",
      element: () => document.getElementById(workRowId(row.id)),
      run: () => (selection ? selection.onOpen(row.id) : openCase(row).then(focusDecision)),
    },
    selectAction(row.id, picked),
    copyLinkAction(
      router.buildLocation(caseTarget(projects, row, { requirement: row.requirement_id })).href,
    ),
  ];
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
              {group.rows.map((row) => (
                <AssignmentRow
                  key={row.id}
                  row={row}
                  actions={rowActions(row)}
                  link={{ ...target(row), ...itemProps(row.id) }}
                  picked={picked}
                  unread={unreadOn.has(row.id) ? row.unread_comments : 0}
                  project={projectName(projects, row)}
                  onClaimed={(result) => {
                    setAnnouncement(result.evaluation.headline ?? "");
                    focusFirstLoaded();
                  }}
                  snoozing={snoozing === row.id}
                  onSnoozing={(open) => setSnoozing(open ? row.id : undefined)}
                  onSnoozed={() => {
                    const next = nextAfter(shown, row.id);
                    if (!next) return;
                    selection?.onMove(next.id);
                    document.getElementById(workRowId(next.id))?.focus();
                  }}
                />
              ))}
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
      <WorkSelection
        rows={shown}
        selection={picked}
        hrefOf={(row) =>
          router.buildLocation(caseTarget(projects, row, { requirement: row.requirement_id })).href
        }
      />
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
  useActions(
    useMemo(
      () =>
        inGroup(
          "Comments",
          rows.map((row) => ({
            id: `comments:${row.case_id}`,
            label: `Comments on Case ${row.number}`,
            detail: row.title,
            keywords: ["unread", "comment", row.title],
            run: () => navigate(target(row)),
          })),
        ),
      [rows, projects, navigate],
    ),
  );
  const router = useRouter();
  if (rows.length === 0) return null;
  return (
    <>
      <ListGroup name="Comments" titled count={total}>
        {rows.map((row) => (
          <WorkRow
            key={row.case_id}
            id={workRowId(row.case_id)}
            actions={[
              {
                id: "open",
                label: "Open",
                scope: "row",
                kind: "navigate",
                run: () => document.getElementById(workRowId(row.case_id))?.click(),
              },
              copyLinkAction(router.buildLocation(target(row)).href),
            ]}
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
export const projectName = (projects: Project[], row: CaseRow) =>
  projects.length > 1 ? projectOf(projects, row)?.name : undefined;
export const caseTarget = (projects: Project[], row: CaseRow, search: CaseSearch): WorkTarget => ({
  to: "/projects/$projectSlug/cases/$caseId",
  params: { projectSlug: projectOf(projects, row)?.slug ?? "", caseId: row.case_id },
  search,
});

/**
 * The columns' places: from 768 px in one line, as the row lists them; on a phone, two lines, the
 * mark, the title, the deadline, and the age first, then the case's number and what it asks, after
 * the owner's column.
 */
const cells = {
  mark: "max-md:order-1 max-md:empty:hidden md:w-8",
  /** From 768 px the owner's room in the row, which its control lies over; every row keeps it. */
  owner: "w-6 shrink-0 max-md:hidden",
  number: "w-20 shrink-0 text-muted-foreground tabular-nums max-md:order-5 max-md:w-auto",
  title: "flex min-w-0 flex-1 items-baseline gap-2 max-md:order-2",
  ask: "min-w-0 truncate text-muted-foreground max-md:order-6 max-md:flex-1 md:w-48 md:shrink-0 md:@max-2xl:hidden",
  fact: "w-28 shrink-0 truncate text-right text-muted-foreground tabular-nums max-md:hidden @max-3xl:hidden",
  due: "w-24 max-md:order-3 max-md:w-auto max-md:empty:hidden",
  age: "w-8 text-right max-md:order-4 max-md:w-auto",
  /** From 768 px, the unread mark hides where the row's checkbox shows over it. */
  marksGiveWay:
    "md:group-hover/row:invisible md:group-focus-within/row:invisible md:group-data-active/row:invisible md:group-has-data-selecting/row:invisible",
  /** From 768 px, the age hides where the row's trailing control shows over it. */
  agesGiveWay:
    "md:*:group-hover/row:invisible md:*:group-focus-within/row:invisible md:*:group-data-active/row:invisible",
};

/**
 * The row's trailing control: from 768 px over the age at the row's right end (its 1 rem padding),
 * seen only while the row is current, hovered, or holds focus; on a phone, a 44 px column after the
 * link, always seen, as there is no pointer or key to say which row.
 */
const trailingControl =
  "flex shrink-0 items-center justify-center max-md:size-11 md:absolute md:inset-y-0 md:right-4 md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100 md:group-data-active/row:opacity-100 md:has-aria-expanded:opacity-100";

/**
 * The checkbox: from 768 px over the unread mark's column, after the row's 1 rem padding; on a
 * phone, a 44 px column before the owner's.
 */
const checkControl = "max-md:order-first md:absolute md:inset-y-0 md:left-4 md:w-8";

/**
 * The owner's control: from 768 px over the owner's room, after the mark's column and the row's
 * padding (1 rem, 2 rem, and a 0.75 rem gap: 3.75 rem); on a phone, a 44 px column before the
 * link, kept empty on a row no one takes so the rows line up.
 */
const ownerControl =
  "flex shrink-0 items-center justify-center max-md:order-first max-md:ml-1 max-md:size-11 md:absolute md:inset-y-0 md:left-15 md:w-6";

/**
 * An assignment's row: its columns, and before its number whose it is (2), with the menu that takes
 * or releases it; t and Shift with T do the same while it is the list's current row. At its end,
 * the snooze control, whose menu h opens on the current row; once the server answers, the row
 * leaves the list and `onSnoozed` hears what to tell the reader.
 */
function AssignmentRow({
  row,
  actions,
  link,
  picked,
  unread,
  project,
  onClaimed,
  snoozing,
  onSnoozing,
  onSnoozed,
}: {
  row: AssignmentListItem;
  actions: Action[];
  link: RowLink;
  picked: RowSelection;
  unread: number;
  project: string | undefined;
  onClaimed: (result: CaseDetail) => void;
  snoozing: boolean;
  onSnoozing: (open: boolean) => void;
  onSnoozed: () => void;
}) {
  const nameOf = useActorNames();
  const owner = rowOwner(row, useSession().actor.id);
  const claim = useClaim(
    { projectId: row.project_id, caseId: row.case_id, requirementId: row.requirement_id },
    onClaimed,
  );
  const action = owner?.action;
  const online = useOnline();
  const snooze = useSnooze(row);
  const sendSnooze = (at: Date) => {
    onSnoozing(false);
    snooze.snooze(at).then(
      onSnoozed,
      // Shown under the row.
      () => undefined,
    );
  };
  // Before the row's last action, its link: taking or releasing, then snoozing.
  const own = [
    ...(action
      ? [
          claimAction(
            action,
            claim,
            "row",
            () => document.getElementById(ownerSlotId(row.id)),
            online,
          ),
        ]
      : []),
    snoozeAction(
      () => document.getElementById(snoozeSlotId(row.id)),
      () => onSnoozing(true),
    ),
  ];
  const fact = row.facts[0];
  return (
    <WorkRow
      id={workRowId(row.id)}
      actions={[...actions.slice(0, -1), ...own, ...actions.slice(-1)]}
      link={link}
      unread={unread}
      number={row.case_number}
      title={row.case_title}
      project={project}
      onBehalfOf={row.on_behalf_of ? `For ${nameOf(row.on_behalf_of) ?? "Unknown"}` : undefined}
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
      check={
        <RowCheckbox
          label={`Select Case ${row.case_number}, ${row.requirement_name}`}
          checked={picked.ids.has(row.id)}
          selecting={picked.ids.size > 0}
          tabIndex={link.tabIndex}
          onToggle={(range) => picked.toggle(row.id, range)}
          className={checkControl}
        />
      }
      owner={
        owner && (
          <OwnerSlot
            id={ownerSlotId(row.id)}
            owner={owner}
            claim={claim}
            tabIndex={link.tabIndex}
          />
        )
      }
      trailing={
        <SnoozeMenu
          id={snoozeSlotId(row.id)}
          open={snoozing}
          onOpenChange={onSnoozing}
          overdue={row.overdue}
          pending={snooze.pending}
          tabIndex={link.tabIndex}
          onSnooze={sendSnooze}
        />
      }
      problem={
        (claim.error && <ErrorMessage error={claim.error} />) ||
        (snooze.error && <ErrorMessage error={snooze.error} />)
      }
    />
  );
}

type RowLink = RowTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;

/**
 * A row of My work, its columns in `cells`' places, the owner's control over its room, and under it
 * any `problem` taking or releasing it met.
 */
function WorkRow({
  id,
  actions,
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
  check,
  owner,
  trailing,
  problem,
}: {
  id: string;
  actions: Action[];
  link: RowLink;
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
  /** The row's checkbox, over its unread mark from 768 px, which gives way to it. */
  check?: ReactNode;
  owner?: ReactNode;
  /** A control over the row's right end from 768 px, where the age gives way to it while the row is current, hovered, or holds focus; after the row on a phone. */
  trailing?: ReactNode;
  problem?: ReactNode;
}) {
  return (
    <RowMenu
      label={`Case ${number}`}
      actions={actions}
      render={
        <li
          data-active={link["data-active"]}
          className="group/row relative max-md:flex max-md:flex-wrap max-md:items-center"
        />
      }
    >
      <Link
        {...link}
        id={id}
        className={cn(
          rowLine,
          "@container min-w-0 flex-1 flex-wrap gap-y-0.5 group-hover/row:bg-muted/50 max-md:gap-x-2 max-md:pl-1 md:flex-nowrap",
        )}
      >
        <UnreadMark count={unread} className={cn(cells.mark, check && cells.marksGiveWay)} />
        <span aria-hidden className={cells.owner} />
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
        <span className={cn("contents", trailing && cells.agesGiveWay)}>{age}</span>
        {/* On a phone, the end of the first line. */}
        <span aria-hidden className="order-4 basis-full md:hidden" />
      </Link>
      {check}
      {owner ? (
        <div className={ownerControl}>{owner}</div>
      ) : (
        <span aria-hidden className={cn(ownerControl, "md:hidden")} />
      )}
      {trailing && <div className={trailingControl}>{trailing}</div>}
      {problem && <div className="basis-full px-4 pb-2">{problem}</div>}
    </RowMenu>
  );
}
