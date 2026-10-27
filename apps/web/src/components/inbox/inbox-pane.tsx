import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Tip } from "@ofrecord/ui/components/tip";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BellIcon, BellOffIcon, CheckIcon, ClockIcon, InboxIcon } from "lucide-react";
import { useRef, useState } from "react";
import { PaneDocument, useOpenDocument } from "@/components/case/case-document-pane";
import { Comments } from "@/components/case/comments";
import { REQUIREMENT_HEADING, RequirementDetail } from "@/components/case/requirement-detail";
import { CaseNumber, caseLabel } from "@/components/case-number";
import { EmptyPane } from "@/components/empty-pane";
import { LoadError } from "@/components/error-message";
import { ExportDownload } from "@/components/export-download";
import { KeyTip } from "@/components/key-tip";
import {
  DueCell,
  ListGroup,
  ListRow,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
} from "@/components/list-rows";
import { headerToggle } from "@/components/list-tools";
import { type PaneCrumb, PaneHeader } from "@/components/pane-header";
import { textLink } from "@/components/tab-link";
import {
  PaneHeading,
  Read,
  useDecisionInView,
  useFocusTurn,
  useSettledCase,
} from "@/components/work/work-pane";
import type { ActionKey } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import {
  anchorOf,
  type InboxRow,
  isReminders,
  owedOf,
  remindersSummary,
  remindersWords,
  requirementOf,
} from "@/lib/inbox";
import { inboxRemindersQuery, useStandings } from "@/lib/inbox-standings";
import { keys } from "@/lib/keys";
import { useRecordOpen } from "@/lib/opens";
import type { ProjectKey } from "@/lib/project-key";
import { useSeenIdle } from "@/lib/read-marker";
import type { Project } from "@/lib/tables";
import { workCount } from "@/lib/work-count";
import { useUndoableWrite } from "@/lib/writes";
import { SnoozeItems } from "./snooze";

/** The pane header's controls and what they do, which the Inbox's keys also do. */
type InboxReminder = Output<"list-inbox-reminders">["items"][number];

export interface PaneControls {
  onDone: () => void;
  onSnooze: (until: Date) => void;
  onUnsnooze: () => void;
  onCustomSnooze: () => void;
  /** The snooze menu, open by its control or by h. */
  snoozeOpen: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
  keys: { done: ActionKey; snooze: ActionKey };
}

/**
 * Beside the Inbox's list from 1280 px, the row chosen, as Linear's pane shows an issue: a header
 * bar held at the top, the case's number, a link to it, and its title on the left, and on the
 * right Follow or Unfollow, Snooze, and Done; then the case's title and facts, the requirement the
 * notice is about (else the first waiting on the reader) with its decision, and the case's
 * comments. A notice about a comment scrolls to it and outlines it; any other scrolls the decision
 * into view. The row chosen last stays shown after Done takes it from the list, so the pane never
 * flashes empty. With nothing chosen, it says in its centre how many groups are unread.
 */
export function InboxPane({
  row,
  projects,
  projectKeyMap,
  unread,
  controls,
  focusTurn,
  onFocused,
  onDecided,
}: {
  row: InboxRow | undefined;
  projects: Project[];
  /** Each Project's key by its id, when the reader sees several. */
  projectKeyMap: ReadonlyMap<string, ProjectKey>;
  unread: number;
  controls: PaneControls;
  focusTurn: boolean;
  onFocused: () => void;
  onDecided: (result: CaseDetail) => void;
}) {
  if (!row)
    return (
      <EmptyPane
        icon={InboxIcon}
        title={
          unread > 0
            ? `${unread} unread ${unread === 1 ? "notice" : "notices"}`
            : "No unread notices"
        }
      >
        <WaitingOnYou />
      </EmptyPane>
    );
  const theCase = row.case;
  if (!theCase)
    return isReminders(row) ? (
      <RemindersPane row={row} controls={controls} projectKeyMap={projectKeyMap} />
    ) : (
      <NoticePane row={row} controls={controls} />
    );
  const slug = projects.find((p) => p.id === theCase.project_id)?.slug ?? "";
  return (
    <PaneCase
      key={row.id}
      row={{ ...row, case: theCase }}
      slug={slug}
      project={projectKeyMap.get(theCase.project_id)}
      controls={controls}
      focusTurn={focusTurn}
      onFocused={onFocused}
      onDecided={onDecided}
    />
  );
}

type CaseRow = InboxRow & { case: NonNullable<InboxRow["case"]> };

/** A notice about no case: what it says, and where to go about it. */
function NoticePane({ row, controls }: { row: InboxRow; controls: PaneControls }) {
  return (
    <section aria-label="Notice" className="flex flex-col">
      <InboxPaneHeader row={row} controls={controls} crumbs={[{ label: "Notice" }]} />
      <div className="flex max-w-2xl flex-col gap-4 px-6 py-6 text-sm">
        <p className="text-base">{row.main.reason}</p>
        {row.main.export && <ExportDownload exportId={row.main.export.id} />}
        {row.main.kind === "checks_ceiling_raised" && (
          <Link to="/settings/organization" className={textLink}>
            Organization settings
          </Link>
        )}
      </div>
    </section>
  );
}

/** What a reminder's ask is now, after it: still on the reader, or the standing's own sentence. */
const standingOf = (standing: InboxReminder["standing"]) =>
  standing?.state === "waiting_on_you" ? "Still waiting on you." : (standing?.sentence ?? null);

/**
 * The reader's automatic reminders folded into one row (wave 7, IW-2): how many, how many still
 * wait on them, and each ask as My work lists it, its case, what it asks and where it stands, and
 * its deadline, each a link to its row in My work, where the work is done. Done and Snooze act on
 * them all.
 */
function RemindersPane({
  row,
  controls,
  projectKeyMap,
}: {
  row: InboxRow;
  controls: PaneControls;
  projectKeyMap: ReadonlyMap<string, ProjectKey>;
}) {
  const items = useQuery(inboxRemindersQuery).data?.items;
  const said = remindersWords(remindersSummary(row, useStandings()));
  return (
    <section aria-label="Reminders" className="flex flex-col">
      <InboxPaneHeader row={row} controls={controls} crumbs={[{ label: "Reminders" }]} />
      <div className="flex max-w-2xl flex-col gap-4 px-6 py-6">
        <div className="flex items-baseline justify-between gap-4">
          <p className="text-sm text-muted-foreground">
            {said.count}
            {said.still && `. ${said.still}.`}
          </p>
          <Link to="/work" className={cn(textLink, "shrink-0 text-sm")}>
            Open My work
          </Link>
        </div>
        {items && items.length > 0 && (
          <ListGroup name="What the reminders are about" titled={false} layout="inset">
            {items.map(({ notice_id, assignment: a, standing }) => (
              <li key={notice_id} className="flex flex-col">
                <ListRow
                  render={
                    <Link to="/work" search={{ case: a.case_id, requirement: a.requirement_id }} />
                  }
                >
                  <RowContent>
                    <RowTitle>
                      <CaseNumber
                        number={a.case_number}
                        project={projectKeyMap.get(a.project_id)}
                        className="text-muted-foreground"
                      />
                      <span className="min-w-0 truncate font-medium">{a.case_title}</span>
                    </RowTitle>
                    <RowReason>
                      {a.ask ?? a.requirement_name}
                      {standingOf(standing) && (
                        <>
                          <span aria-hidden> · </span>
                          {standingOf(standing)}
                        </>
                      )}
                    </RowReason>
                  </RowContent>
                  <RowEnds>
                    {(a.overdue || a.due_at) && (
                      <DueCell
                        overdue={a.overdue}
                        dueAt={a.due_at}
                        dueOn={a.due_on}
                        sentence={a.due_sentence}
                        className="mt-auto"
                      />
                    )}
                  </RowEnds>
                </ListRow>
              </li>
            ))}
          </ListGroup>
        )}
      </div>
    </section>
  );
}

/**
 * The row's case: at once, as far as the cache holds it; once the row has stayed chosen a moment,
 * read and shown whole, so keys pressed in a run read none of the rows passed.
 */
function PaneCase({
  row,
  slug,
  project,
  controls,
  focusTurn,
  onFocused,
  onDecided,
}: {
  row: CaseRow;
  slug: string;
  project: ProjectKey | undefined;
  controls: PaneControls;
  focusTurn: boolean;
  onFocused: () => void;
  onDecided: (result: CaseDetail) => void;
}) {
  const { settled, options, retry, state } = useSettledCase(row.case.project_id, row.case.id);
  const detail = state?.data;
  const anchor = anchorOf(row);
  const shown = settled && detail !== undefined;
  const requirementId = requirementOf(row);
  const requirement =
    detail?.evaluation.requirements.find((r) => r.id === requirementId) ??
    detail?.evaluation.requirements.find((r) => detail.evaluation.waitingOnYou.includes(r.id));
  const section = useRef<HTMLElement>(null);
  const { file, close: closeFile } = useOpenDocument(detail);
  useRecordOpen(row.case.project_id, row.case.id, file?.id, undefined, shown);
  useDecisionInView(shown && !anchor, section);
  useFocusTurn(focusTurn, shown, onFocused);
  const caseLink = {
    to: "/projects/$projectSlug/cases/$caseId",
    params: { projectSlug: slug, caseId: row.case.id },
  } as const;
  return (
    <section
      ref={section}
      aria-label={caseLabel(row.case.number, project)}
      className="flex flex-col"
    >
      {settled && <Read options={options} />}
      <InboxPaneHeader
        row={row}
        controls={controls}
        detail={detail}
        crumbs={[
          {
            label: <CaseNumber number={row.case.number} project={project} />,
            link: (
              <Link {...caseLink} search={requirement ? { requirement: requirement.id } : {}} />
            ),
            className:
              "rounded-sm text-foreground tabular-nums outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
          },
          { label: row.case.title },
        ]}
      />
      {state?.status === "error" && !detail ? (
        <LoadError
          what={caseLabel(row.case.number, project)}
          error={state.error}
          retry={retry}
          className="md:px-6"
        />
      ) : (
        <PaneBody
          row={row}
          detail={settled ? detail : undefined}
          title={detail?.title ?? row.case.title}
          shownDetail={detail}
          requirement={requirement}
          file={file}
          closeFile={closeFile}
          onDecided={onDecided}
        />
      )}
    </section>
  );
}

/**
 * The pane's case below its header: its heading, what it still owes, its requirement with the
 * decision, and its comments. A document open (`file`) takes the list's column beside it, as from
 * My work's pane (`PaneDocument`), and Escape in the decision closes it.
 */
function PaneBody({
  row,
  detail,
  shownDetail,
  title,
  requirement,
  file,
  closeFile,
  onDecided,
}: {
  row: CaseRow;
  /** The case once settled, which the requirement and comments wait for. */
  detail: CaseDetail | undefined;
  /** The case as read so far, which the heading shows at once. */
  shownDetail: CaseDetail | undefined;
  title: string;
  requirement: CaseDetail["evaluation"]["requirements"][number] | undefined;
  file: ReturnType<typeof useOpenDocument>["file"];
  closeFile: () => void;
  onDecided: (result: CaseDetail) => void;
}) {
  const anchor = anchorOf(row);
  const [comments, setComments] = useState<HTMLElement | null>(null);
  const seen = useSeenIdle(comments);
  return (
    <div className="flex max-w-2xl flex-col gap-6 px-6 py-6">
      {file && shownDetail && <PaneDocument detail={shownDetail} file={file} />}
      <div className="flex flex-col gap-6">
        <PaneHeading title={title} detail={shownDetail} />
        <OwedLink row={row} detail={shownDetail} />
      </div>
      {detail && requirement && (
        <div className="border-t pt-6">
          <RequirementDetail
            key={requirement.id}
            detail={detail}
            requirement={requirement}
            menu={false}
            onDecided={onDecided}
            onClose={
              file ? closeFile : () => focusShown(document.getElementById(REQUIREMENT_HEADING))
            }
          />
        </div>
      )}
      {detail && (
        <section
          ref={setComments}
          aria-labelledby="inbox-comments"
          className="flex flex-col gap-2 border-t pt-6"
        >
          <h2 id="inbox-comments" className="text-sm font-medium">
            Comments
          </h2>
          <Comments
            place={{ subject: { case_id: row.case.id }, projectId: row.case.project_id }}
            outlined={anchor}
            seen={seen}
          />
        </section>
      )}
    </div>
  );
}

/**
 * Where an ask the row told of still waits on the reader, the way to it in My work, which holds
 * what is owed while the Inbox holds what happened (DECISIONS.md, Inbox and My work stay separate
 * places); nothing once it no longer waits on them.
 */
function OwedLink({ row, detail }: { row: CaseRow; detail: CaseDetail | undefined }) {
  const owed = owedOf(row, useStandings())?.requirement;
  // The case as the pane holds it is the truth: once the reader decided, it no longer waits.
  if (!owed || (detail && !detail.evaluation.waitingOnYou.includes(owed.id))) return null;
  return (
    <p className="-mt-3 text-sm text-muted-foreground">
      {owed.name} waits on you.{" "}
      <Link to="/work" search={{ case: row.case.id, requirement: owed.id }} className={textLink}>
        Open in My work
      </Link>
    </p>
  );
}

/**
 * The pane's header bar (`PaneHeader`): `crumbs` on the left; on the right, for a case, Follow or
 * Unfollow, then Snooze and Done, each a round icon with its name and key.
 */
function InboxPaneHeader({
  row,
  controls,
  detail,
  crumbs,
}: {
  row: InboxRow;
  controls: PaneControls;
  detail?: CaseDetail | undefined;
  crumbs: PaneCrumb[];
}) {
  return (
    <PaneHeader crumbs={crumbs}>
      <div className="flex shrink-0 items-center gap-1">
        {row.case && detail && <FollowButton detail={detail} />}
        <DropdownMenu open={controls.snoozeOpen} onOpenChange={controls.onSnoozeOpenChange}>
          <KeyTip label="Snooze" bound={controls.keys.snooze}>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  touch
                  aria-label="Snooze"
                  className="rounded-full text-muted-foreground"
                />
              }
            >
              <ClockIcon aria-hidden />
            </DropdownMenuTrigger>
          </KeyTip>
          <DropdownMenuContent align="end" className="w-auto min-w-60">
            <DropdownMenuGroup>
              <SnoozeItems
                snoozedUntil={row.snoozed_until}
                onSnooze={controls.onSnooze}
                onUnsnooze={controls.onUnsnooze}
                onCustom={controls.onCustomSnooze}
              />
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <KeyTip label="Done" bound={controls.keys.done}>
          <Button
            variant="ghost"
            size="icon-sm"
            touch
            aria-label="Done"
            onClick={controls.onDone}
            className="rounded-full text-muted-foreground"
          >
            <CheckIcon aria-hidden />
          </Button>
        </KeyTip>
      </div>
    </PaneHeader>
  );
}

/**
 * Follow or Unfollow the case, as Linear's bell subscribes to an issue: one press, shown at once,
 * said in a toast whose Undo does the other.
 */
function FollowButton({ detail }: { detail: CaseDetail }) {
  const queryClient = useQueryClient();
  const caseId = detail.case.id;
  const projectId = detail.case.project_id;
  const setFollowing = (following: boolean) =>
    queryClient.setQueryData<CaseDetail>(keys.caseDetail(caseId), (d) => d && { ...d, following });
  const body = { project_id: projectId, case_id: caseId };
  const said = (follow: boolean) =>
    follow ? `Following Case ${detail.case.number}` : `Unfollowed Case ${detail.case.number}`;
  const follow = useUndoableWrite("follow-case", {
    invalidates: [keys.caseDetail(caseId)],
    undo: () => ({
      title: said(true),
      revert: (send) => {
        setFollowing(false);
        return send("unfollow-case", body);
      },
    }),
  });
  const unfollow = useUndoableWrite("unfollow-case", {
    invalidates: [keys.caseDetail(caseId)],
    undo: () => ({
      title: said(false),
      revert: (send) => {
        setFollowing(true);
        return send("follow-case", body);
      },
    }),
  });
  const following = detail.following;
  const label = following ? "Unfollow" : "Follow";
  const Icon = following ? BellOffIcon : BellIcon;
  return (
    <Tip
      label={
        following
          ? "Unfollow: its decisions and comments stop reaching your inbox"
          : "Follow: its decisions and comments reach your inbox"
      }
    >
      <Toggle
        aria-label={label}
        pressed={following}
        onPressedChange={(next: boolean) => {
          setFollowing(next);
          (next ? follow : unfollow).mutate(body);
        }}
        // The bell's glyph says which; no tint at rest, as Linear's subscribe bell has none.
        className={cn(headerToggle, "aria-pressed:bg-transparent aria-pressed:hover:bg-muted")}
      >
        <Icon aria-hidden />
      </Toggle>
    </Tip>
  );
}

/**
 * What waits on the reader beside what is new (wave 7, D-11), as Slack keeps its asks apart from
 * its activity: "18 wait on you · 7 overdue" and the way to My work; nothing while none waits.
 */
function WaitingOnYou() {
  const asks = useQuery(workCount()).data;
  const overdue = useQuery(workCount("overdue")).data;
  if (!asks) return null;
  return (
    <>
      {asks} {asks === 1 ? "waits" : "wait"} on you
      {overdue ? ` · ${overdue} overdue` : ""}.{" "}
      <Link to="/work" className={textLink}>
        Open My work
      </Link>
    </>
  );
}
