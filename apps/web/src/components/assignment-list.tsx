import type { AssignmentListItem, CaseDetail } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { claimAction, OwnerMark, useClaim } from "@/components/case/claim-button";
import { DECIDE_KEY, focusDecision } from "@/components/case/decision-panel";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { CaseNumber, caseLabel } from "@/components/case-number";
import { ErrorMessage } from "@/components/error-message";
import {
  DueCell,
  groupRuns,
  ListGroup,
  ListRow,
  RowAge,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
  type SelectionRun,
  selectionRun,
  shiftExtends,
} from "@/components/list-rows";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { type Action, inGroup, useActions } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { focusShown, useFocusKept } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { rowOwner } from "@/lib/owner";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { useSession } from "@/lib/session";
import { type Project, projectList, useActorNames } from "@/lib/tables";
import {
  type Deadline,
  deadlineOf,
  selectionOf,
  type WorkOrder,
  type WorkSearch,
} from "@/lib/work";
import { WorkSelection } from "./work/work-selection";

const deadlineNames: Record<Deadline, string> = {
  overdue: "Overdue",
  due_soon: "Due soon",
  later: "Later",
};

/**
 * My work's assignments in the order shown, kept as they are read again: by deadline in its groups,
 * or in `order` without them.
 */
export function useWorkOrder(rows: AssignmentListItem[], order: WorkOrder = "deadline") {
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  return useSteadyOrder(rows, `work:${order}`, {
    groupOf: order === "deadline" ? deadlineOf : undefined,
    memory: `work@${entry}`,
  });
}

/** The id of My work's row for an assignment. */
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
 * What waits on the reader, `rows` in the order shown, under "Waiting on you", as Linear's My
 * issues lists them: each row two lines with no control on it, at rest or under the pointer. The
 * first says what it is, the case's number, led by its Project's key when the reader sees several
 * as the Inbox's rows are, and its title in full, whose it is beside the title on a delegator's
 * row (2), then the taker's mark once
 * someone took it and how long it has waited; the second says why it is here, what the requirement
 * asks and the case's first fact, then its deadline when it has one. By deadline, Overdue, Due soon,
 * and Later each lead under a heading when more than one is present. Arrow keys or j and k move
 * through the rows, Enter opens a row, x, Shift with a press or with J or K, and Cmd with A select
 * them, and each Show more leaves focus on the first row it reads. With a `selection`, a row
 * chooses it rather than opening its case. t on the current row takes it from its pool and Shift
 * with T releases it, as its menu does; once applied, whom the case waits on is announced.
 */
export function AssignmentList({
  rows: shown,
  more,
  grouped = true,
  selection,
  held,
}: {
  rows: AssignmentListItem[];
  /** The row the reader is reading that no longer waits on them, held in place until they move on. */
  held?: string | undefined;
  more?: Pages | undefined;
  /** Under the deadline headings, as the rows are ordered by deadline. */
  grouped?: boolean;
  selection?: Selection | undefined;
}) {
  const projects = useSuspenseQuery(projectList).data.items;
  const projectKeyMap = useMemo(() => projectKeys(projects), [projects]);
  const [announcement, setAnnouncement] = useState("");
  // Where focus returns once a take or a release is applied, as the store may draw the row anew.
  const keepFocus = useFocusKept();
  const target = (row: AssignmentListItem): RowTarget =>
    selection
      ? { to: ".", search: keepList(selectionOf(row)), replace: true, resetScroll: false }
      : caseTarget(projects, row, { requirement: row.requirement_id });
  const navigate = useNavigate();
  const order = useMemo(() => shown.map((row) => row.id), [shown]);
  const {
    itemProps,
    focusFirstLoaded,
    selection: picked,
  } = useListNavigation(order, selection?.onOpen, more?.isFetchingNextPage, {
    primary: true,
    onMove: selection?.onMove,
    at: selection?.selected,
    selectable: true,
  });
  const openCase = async (row: AssignmentListItem) => {
    await navigate(caseTarget(projects, row, { requirement: row.requirement_id }));
    focusShown(document.getElementById(REQUIREMENT_HEADING));
  };
  useActions(
    useMemo(
      () =>
        inGroup(
          "Waiting on you",
          shown.map((row) => ({
            id: row.id,
            label: row.case_title,
            detail: row.requirement_name,
            marks: row.overdue ? <Overdue /> : undefined,
            keywords: [
              row.ask ?? "",
              `Case ${row.case_number}`,
              ...row.facts.map((fact) => fact.text),
            ],
            run: () => openCase(row),
          })),
        ),
      [shown, projects, navigate],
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
  const groups = grouped
    ? groupRuns(shown, deadlineOf)
    : [{ key: "all", rows: shown }].filter((group) => group.rows.length > 0);

  return (
    <>
      {(shown.length > 0 || more?.hasNextPage) && (
        <section aria-label="Waiting on you" className="pb-2">
          {groups.map((group) => (
            <ListGroup
              key={group.key}
              name={deadlineNames[group.key as Deadline] ?? "Waiting on you"}
              titled={groups.length > 1}
              layout="inset"
            >
              {group.rows.map((row) => (
                <AssignmentRow
                  key={row.id}
                  row={row}
                  actions={rowActions(row)}
                  link={{ ...target(row), ...itemProps(row.id) }}
                  run={selectionRun(picked.ids, order, row.id)}
                  picked={picked}
                  project={projectKeyMap.get(row.project_id)}
                  left={row.id === held}
                  onClaimed={(result) => {
                    setAnnouncement(result.evaluation.headline ?? "");
                    keepFocus(workRowId(row.id));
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

/** A row chosen in place keeps the list's filters and order in the address. */
const keepList =
  (chosen: Pick<WorkSearch, "case" | "requirement">) =>
  ({ case: _case, requirement: _requirement, file: _file, ...list }: WorkSearch): WorkSearch => ({
    ...list,
    ...chosen,
  });

type WorkTarget = {
  to: "/projects/$projectSlug/cases/$caseId";
  params: { projectSlug: string; caseId: string };
  search: CaseSearch;
};
/** A row's link: to its case, or, beside the list, choosing it in place. */
type RowTarget =
  | WorkTarget
  | {
      to: ".";
      search: (prev: WorkSearch) => WorkSearch;
      replace: true;
      resetScroll: false;
    };

type CaseRow = { project_id: string; case_id: string };
const projectOf = (projects: Project[], row: CaseRow) =>
  projects.find((p) => p.id === row.project_id);
const caseTarget = (projects: Project[], row: CaseRow, search: CaseSearch): WorkTarget => ({
  to: "/projects/$projectSlug/cases/$caseId",
  params: { projectSlug: projectOf(projects, row)?.slug ?? "", caseId: row.case_id },
  search,
});

type RowLink = RowTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;

/**
 * An assignment's row, as `AssignmentList` draws it; under it any problem taking or releasing it
 * met. Its menu takes or releases it where the reader may, as t and Shift with T do while it is the
 * list's current row.
 */
function AssignmentRow({
  row,
  actions,
  link,
  run,
  picked,
  project,
  left = false,
  onClaimed,
}: {
  row: AssignmentListItem;
  /** No longer waiting on the reader, held in place while they read it. */
  left?: boolean;
  actions: Action[];
  link: RowLink;
  run: SelectionRun | undefined;
  picked: RowSelection;
  project: ProjectKey | undefined;
  onClaimed: (result: CaseDetail) => void;
}) {
  const nameOf = useActorNames();
  const owner = rowOwner(row, useSession().actor.id);
  const claim = useClaim(
    { projectId: row.project_id, caseId: row.case_id, requirementId: row.requirement_id },
    onClaimed,
  );
  const online = useOnline();
  const action = owner?.action;
  // Before the row's last action, its link: taking or releasing.
  const own = action
    ? [claimAction(action, claim, "row", () => document.getElementById(workRowId(row.id)), online)]
    : [];
  const fact = row.facts[0];
  const onBehalfOf = row.on_behalf_of ? `For ${nameOf(row.on_behalf_of) ?? "Unknown"}` : undefined;
  return (
    <RowMenu
      label={caseLabel(row.case_number, project)}
      actions={[...actions.slice(0, -1), ...own, ...actions.slice(-1)]}
      render={<li data-active={link["data-active"]} className="flex flex-col" />}
    >
      <ListRow
        run={run}
        render={
          <Link
            {...link}
            {...shiftExtends(() => picked.toggle(row.id, true))}
            id={workRowId(row.id)}
          />
        }
      >
        <RowContent>
          <RowTitle>
            <CaseNumber
              number={row.case_number}
              project={project}
              className="text-muted-foreground"
            />
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="min-w-0 truncate font-medium">{row.case_title}</span>
              {onBehalfOf && (
                <span className="max-w-1/2 shrink-0 truncate font-medium">{onBehalfOf}</span>
              )}
            </span>
          </RowTitle>
          {/* Positioned, so the fact's words to a screen reader are clipped with the line. */}
          <RowReason className="relative">
            {left ? "No longer waiting on you" : (row.ask ?? row.requirement_name)}
            {fact && (
              <>
                <span aria-hidden> · </span>
                <span className="sr-only">, {fact.label}: </span>
                <span className="tabular-nums">{fact.text}</span>
              </>
            )}
          </RowReason>
        </RowContent>
        <RowEnds>
          <span className="flex items-center gap-2">
            <OwnerMark owner={owner} />
            <RowAge at={row.since} label="Waiting since" />
          </span>
          <Due row={row} />
        </RowEnds>
      </ListRow>
      {claim.error && (
        <div className="px-3 pb-2">
          <ErrorMessage error={claim.error} />
        </div>
      )}
    </RowMenu>
  );
}

/** The deadline, at the end of the row's second line, only when it has one. */
function Due({ row }: { row: AssignmentListItem }): ReactNode {
  if (!row.overdue && !row.due_at) return null;
  return (
    <DueCell
      overdue={row.overdue}
      dueAt={row.due_at}
      dueOn={row.due_on}
      sentence={row.due_sentence}
      className={cn(row.overdue && "text-foreground")}
    />
  );
}
