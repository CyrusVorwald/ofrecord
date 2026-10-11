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
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BellIcon, BellOffIcon, CheckIcon, ClockIcon, InboxIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Comments } from "@/components/case/comments";
import { REQUIREMENT_HEADING, RequirementDetail } from "@/components/case/requirement-detail";
import { EmptyPane } from "@/components/empty-pane";
import { LoadError } from "@/components/error-message";
import { headerToggle } from "@/components/list-tools";
import { textLink } from "@/components/tab-link";
import {
  PaneHeading,
  Read,
  useDecisionInView,
  useFocusTurn,
  useSettledCase,
} from "@/components/work/work-pane";
import type { ActionKey } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { anchorOf, type InboxRow, requirementOf } from "@/lib/inbox";
import { keys } from "@/lib/keys";
import { useSeenIdle } from "@/lib/read-marker";
import type { Project } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { SnoozeItems } from "./snooze";

/** The pane header's controls and what they do, which the Inbox's keys also do. */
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
  unread,
  controls,
  focusTurn,
  onFocused,
  onDecided,
}: {
  row: InboxRow | undefined;
  projects: Project[];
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
      />
    );
  const theCase = row.case;
  if (!theCase) return <NoticePane row={row} controls={controls} />;
  const slug = projects.find((p) => p.id === theCase.project_id)?.slug ?? "";
  return (
    <PaneCase
      key={row.id}
      row={{ ...row, case: theCase }}
      slug={slug}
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
      <PaneHeader row={row} controls={controls} crumb={<span>Notice</span>} />
      <div className="flex max-w-2xl flex-col gap-4 px-6 py-6 text-sm">
        <p className="text-base">{row.main.reason}</p>
        {row.main.kind === "checks_ceiling_raised" && (
          <Link to="/settings/organization" className={textLink}>
            Organization settings
          </Link>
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
  controls,
  focusTurn,
  onFocused,
  onDecided,
}: {
  row: CaseRow;
  slug: string;
  controls: PaneControls;
  focusTurn: boolean;
  onFocused: () => void;
  onDecided: (result: CaseDetail) => void;
}) {
  const { settled, options, state } = useSettledCase(row.case.project_id, row.case.id);
  const detail = state?.data;
  const anchor = anchorOf(row);
  const shown = settled && detail !== undefined;
  const requirementId = requirementOf(row);
  const requirement =
    detail?.evaluation.requirements.find((r) => r.id === requirementId) ??
    detail?.evaluation.requirements.find((r) => detail.evaluation.waitingOnYou.includes(r.id));
  const section = useRef<HTMLElement>(null);
  const [comments, setComments] = useState<HTMLElement | null>(null);
  const seen = useSeenIdle(comments);
  useDecisionInView(shown && !anchor, section);
  useFocusTurn(focusTurn, shown, onFocused);
  const caseLink = {
    to: "/projects/$projectSlug/cases/$caseId",
    params: { projectSlug: slug, caseId: row.case.id },
  } as const;
  return (
    <section ref={section} aria-label={`Case ${row.case.number}`} className="flex flex-col">
      {settled && <Read options={options} />}
      <PaneHeader
        row={row}
        controls={controls}
        detail={detail}
        crumb={
          <>
            <Link
              {...caseLink}
              search={requirement ? { requirement: requirement.id } : {}}
              className="shrink-0 rounded-sm text-foreground tabular-nums outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Case {row.case.number}
            </Link>
            <span className="truncate">{row.case.title}</span>
          </>
        }
      />
      {state?.status === "error" && !detail ? (
        <LoadError what={`Case ${row.case.number}`} error={state.error} className="md:px-6" />
      ) : (
        <div className="flex max-w-2xl flex-col gap-6 px-6 py-6">
          <PaneHeading title={detail?.title ?? row.case.title} detail={detail} />
          {detail && settled && requirement && (
            <div className="border-t pt-6">
              <RequirementDetail
                key={requirement.id}
                detail={detail}
                requirement={requirement}
                menu={false}
                onDecided={onDecided}
                onClose={() => focusShown(document.getElementById(REQUIREMENT_HEADING))}
              />
            </div>
          )}
          {detail && settled && (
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
      )}
    </section>
  );
}

/**
 * The pane's header bar, held at its top, 48 px as the list's: `crumb` on the left; on the right,
 * for a case, Follow or Unfollow, then Snooze and Done, each a round icon with its name and key.
 */
function PaneHeader({
  row,
  controls,
  detail,
  crumb,
}: {
  row: InboxRow;
  controls: PaneControls;
  detail?: CaseDetail | undefined;
  crumb: ReactNode;
}) {
  return (
    <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b bg-background px-6 text-sm">
      <p className="flex min-w-0 items-baseline gap-2 text-muted-foreground">{crumb}</p>
      <div className="flex shrink-0 items-center gap-1">
        {row.case && detail && <FollowButton detail={detail} />}
        <DropdownMenu open={controls.snoozeOpen} onOpenChange={controls.onSnoozeOpenChange}>
          <Tip label="Snooze" shortcut={controls.keys.snooze.display}>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  touch
                  aria-label="Snooze"
                  aria-keyshortcuts={controls.keys.snooze.aria}
                  className="rounded-full text-muted-foreground"
                />
              }
            >
              <ClockIcon aria-hidden />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="min-w-60">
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
        <Tip label="Done" shortcut={controls.keys.done.display}>
          <Button
            variant="ghost"
            size="icon-sm"
            touch
            aria-label="Done"
            aria-keyshortcuts={controls.keys.done.aria}
            onClick={controls.onDone}
            className="rounded-full text-muted-foreground"
          >
            <CheckIcon aria-hidden />
          </Button>
        </Tip>
      </div>
    </div>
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
