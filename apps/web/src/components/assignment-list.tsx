import type { AssignmentListItem, CaseDetail } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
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
  UnreadDot,
} from "@/components/list-rows";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { Overdue } from "@/components/status";
import { WhenChooser } from "@/components/when-chooser";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { type Action, inGroup, useActions } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { awayOf } from "@/lib/delegations";
import { focusShown, useFocusKept } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { rowOwner } from "@/lib/owner";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { REMIND_KEY, useRemindMe } from "@/lib/reminders";
import { useSession } from "@/lib/session";
import { delegationList, type Project, projectList, useActorNames } from "@/lib/tables";
import {
  byCheckGroup,
  type CheckGroup,
  caseTogether,
  checkGroupNames,
  checkGroupOf,
  type Deadline,
  deadlineOf,
  forKey,
  forOthersLast,
  selectionOf,
  sinceLastLook,
  type WorkGrouping,
  type WorkOrder,
  type WorkSearch,
  whoseOf,
} from "@/lib/work";
import { signalKey, useSignals } from "@/lib/work-signals";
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
export function useWorkOrder(
  rows: AssignmentListItem[],
  order: WorkOrder = "deadline",
  grouping: WorkGrouping = "deadline",
) {
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const signals = useSignals();
  const checksOf = (row: AssignmentListItem) => signals[signalKey(row)]?.checks;
  const checks = order === "deadline" && grouping === "checks";
  const groupOf =
    order === "deadline"
      ? checks
        ? (row: AssignmentListItem) => checkGroupOf(checksOf(row))
        : deadlineOf
      : undefined;
  return useSteadyOrder(
    caseTogether(checks ? byCheckGroup(rows, checksOf) : rows, groupOf),
    `work:${order}:${grouping}`,
    { groupOf, memory: `work@${entry}` },
  );
}

/** The id of My work's row for an assignment. */
export const workRowId = (id: string) => `work-${id}`;

/**
 * From 1280 px, the row chosen to show beside the list: a row's link chooses it in place of the
 * address; `selected` is the chosen row's id, `onMove` hears each key that moves the cursor, and
 * `onOpen` each Enter, and D with `decide`, which alone puts focus on the decision.
 */
export interface Selection {
  selected: string | undefined;
  onMove: (id: string) => void;
  onOpen: (id: string, decide?: boolean) => void;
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
  rows,
  more,
  grouped = true,
  grouping = "deadline",
  seenAt,
  selection,
  held,
}: {
  rows: AssignmentListItem[];
  /** The row the reader is reading that no longer waits on them, held in place until they move on. */
  held?: string | undefined;
  more?: Pages | undefined;
  /** Under the deadline headings, as the rows are ordered by deadline. */
  grouped?: boolean;
  /** Under the deadline's headings, or those of what the checks found (wave 7, IW-3). */
  grouping?: WorkGrouping | undefined;
  /** When the reader last looked at My work, before this visit; rows after it are marked. */
  seenAt?: string | null | undefined;
  selection?: Selection | undefined;
}) {
  const projects = useSuspenseQuery(projectList).data.items;
  const projectKeyMap = useMemo(() => projectKeys(projects), [projects]);
  // What a delegation made the reader's comes last, under whose it is (wave 7, D-5).
  const shown = useMemo(() => (grouped ? forOthersLast(rows) : rows), [rows, grouped]);
  const forWhom = useForWhom();
  const [announcement, setAnnouncement] = useState("");
  // The row whose case "Remind me" is choosing a time for (wave 7, IW-7).
  const [reminding, setReminding] = useState<AssignmentListItem>();
  const remind = useRemindMe();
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
  const openCase = useCallback(
    async (row: AssignmentListItem) => {
      await navigate(caseTarget(projects, row, { requirement: row.requirement_id }));
      focusShown(document.getElementById(REQUIREMENT_HEADING));
    },
    [navigate, projects],
  );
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
      [shown, openCase],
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
      run: () => (selection ? selection.onOpen(row.id, true) : openCase(row).then(focusDecision)),
    },
    {
      id: "remind",
      label: "Remind me…",
      key: REMIND_KEY,
      scope: "row",
      kind: "focus",
      opens: true,
      element: () => document.getElementById(workRowId(row.id)),
      run: () => setReminding(row),
    },
    selectAction(row.id, picked),
    copyLinkAction(
      router.buildLocation(caseTarget(projects, row, { requirement: row.requirement_id })).href,
    ),
  ];
  const byChecks = grouping === "checks";
  // The pool's mark only where shared rows sit among the reader's own (IW-4).
  const pools =
    shown.some((row) => whoseOf(row) === "shared") && shown.some((row) => whoseOf(row) === "named");
  const signals = useSignals();
  const groups = grouped
    ? groupRuns(shown, (row) => {
        if (row.on_behalf_of) return forKey(row.on_behalf_of);
        return byChecks ? checkGroupOf(signals[signalKey(row)]?.checks) : deadlineOf(row);
      })
    : [{ key: "all", rows: shown }].filter((group) => group.rows.length > 0);
  const nameOf = (key: string) =>
    forWhom(key) ??
    (byChecks ? checkGroupNames[key as CheckGroup] : deadlineNames[key as Deadline]) ??
    "Waiting on you";

  return (
    <>
      {(shown.length > 0 || more?.hasNextPage) && (
        <section aria-label="Waiting on you" className="pb-2">
          {groups.map((group) => (
            <ListGroup
              key={group.key}
              name={nameOf(group.key)}
              titled={groups.length > 1 || byChecks || group.key.startsWith("for:")}
              layout="inset"
            >
              {group.rows.map((row, i) => (
                <AssignmentRow
                  key={row.id}
                  row={row}
                  also={group.rows[i - 1]?.case_id === row.case_id}
                  actions={rowActions(row)}
                  link={{ ...target(row), ...itemProps(row.id) }}
                  run={selectionRun(picked.ids, order, row.id)}
                  picked={picked}
                  project={projectKeyMap.get(row.project_id)}
                  left={row.id === held}
                  mark={sinceLastLook(
                    { since: row.since, changed_at: signals[signalKey(row)]?.changed_at },
                    seenAt,
                  )}
                  concerns={signals[signalKey(row)]?.checks.concerns ?? 0}
                  pools={pools}
                  // Under its delegator's heading, the row need not say whose it is.
                  headed={grouped}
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
      <WhenChooser
        purpose="remind"
        open={reminding !== undefined}
        anchor={() => (reminding ? document.getElementById(workRowId(reminding.id)) : null)}
        onOpenChange={(open) => {
          if (!open) setReminding(undefined);
        }}
        onChoose={(until) =>
          reminding &&
          remind.set({ projectId: reminding.project_id, caseId: reminding.case_id }, until)
        }
      />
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

/**
 * A delegator's heading over the asks their delegation made the reader's: "For Rowan Reviewer,
 * until 29 Oct" (wave 7, daily walkthrough D-5), the day from the delegation in force.
 */
function useForWhom() {
  const me = useSession().actor.id;
  const nameOf = useActorNames();
  const delegations = useQuery(delegationList).data?.items ?? [];
  return (key: string) => {
    if (!key.startsWith("for:")) return undefined;
    const from = key.slice(4);
    const who = nameOf(from) ?? "someone";
    const away = awayOf(
      delegations.filter((d) => d.to_actor_id === me),
      from,
      nameOf,
    );
    return away ? `For ${who}, until ${away.day}` : `For ${who}`;
  };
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
  mark,
  concerns = 0,
  pools = false,
  also = false,
  headed = false,
  onClaimed,
}: {
  /** Under a heading that names whose it is, a delegator's row says it no more (D-5). */
  headed?: boolean;
  /** Another requirement of the case of the row above it, which its second line says. */
  also?: boolean;
  /** Draw the pool's mark on a shared row, as the list mixes them with the reader's own. */
  pools?: boolean;
  /** How many concerns its case's Checks found (wave 7, IW-3). */
  concerns?: number;
  row: AssignmentListItem;
  /** New or changed since the reader last looked at My work. */
  mark?: "new" | "changed" | undefined;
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
  const onBehalfOf =
    row.on_behalf_of && !headed ? `For ${nameOf(row.on_behalf_of) ?? "Unknown"}` : undefined;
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
            <UnreadDot unread={row.unread_comments > 0} label="Unread comments" />
            <CaseNumber
              number={row.case_number}
              project={project}
              className="text-muted-foreground"
            />
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="min-w-0 truncate font-medium">{row.case_title}</span>
              {mark && <SinceMark mark={mark} />}
              {onBehalfOf && (
                <span className="max-w-1/2 shrink-0 truncate font-medium">{onBehalfOf}</span>
              )}
            </span>
          </RowTitle>
          {/* Positioned, so the fact's words to a screen reader are clipped with the line. */}
          <RowReason className="relative">
            {concerns > 0 && <ConcernMark count={concerns} />}
            {also && !left && "Also: "}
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
            <OwnerMark owner={owner} pools={pools} />
            <RowAge at={row.since} label="Waiting since" labelled />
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

/**
 * A quiet mark before the ask when a check found a concern, "1 concern", as Ramp's queue flags a
 * request: advice to look at, never a verdict, so no colour beyond the warning glyph's.
 */
function ConcernMark({ count }: { count: number }) {
  return (
    <span className="mr-1.5 inline-flex items-center gap-1 align-baseline">
      <TriangleAlertIcon aria-hidden className="size-3 self-center text-warning" />
      {count === 1 ? "1 concern" : `${count} concerns`}
      <span aria-hidden> · </span>
      <span className="sr-only">. </span>
    </span>
  );
}

/** "New" or "Changed" beside the title, since the reader last looked at My work (wave 7, OWN-1). */
function SinceMark({ mark }: { mark: "new" | "changed" }) {
  return (
    <span className="shrink-0 rounded-sm bg-muted px-1.5 text-xs font-medium text-foreground">
      {mark === "new" ? "New" : "Changed"}
      <span className="sr-only"> since you last looked</span>
    </span>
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
