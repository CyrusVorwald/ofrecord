import type { InboxNoticeKind } from "@ofrecord/schemas/lists";
import { Avatar, AvatarBadge, AvatarFallback } from "@ofrecord/ui/components/avatar";
import { ItemMedia } from "@ofrecord/ui/components/item";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
  AlarmClockIcon,
  ArrowRightLeftIcon,
  AtSignIcon,
  BellRingIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  DownloadIcon,
  LayersIcon,
  type LucideIcon,
  MessageSquareIcon,
  PlaneIcon,
  PlaneLandingIcon,
  ReplyIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  Undo2Icon,
  UploadIcon,
  UserRoundXIcon,
} from "lucide-react";
import { CaseNumber, caseLabel } from "@/components/case-number";
import { ExportDownload } from "@/components/export-download";
import {
  ListGroup,
  ListRow,
  RowAge,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
  type SelectionRun,
  shiftExtends,
  UnreadDot,
} from "@/components/list-rows";
import { RowMenu } from "@/components/row-menu";
import { type Pages, ShowMore } from "@/components/show-more";
import { CaseStateGlyph } from "@/components/status";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { exportKindNames } from "@/lib/exports";
import {
  alsoSaid,
  formatSnooze,
  type InboxNotice,
  type InboxRow,
  isReminders,
  remindersSummary,
  remindersTitle,
  remindersWords,
  standingWords,
} from "@/lib/inbox";
import { useStandings } from "@/lib/inbox-standings";
import { initialsOf } from "@/lib/owner";
import type { ProjectKey } from "@/lib/project-key";

/** The id of the Inbox's row for a group. */
export const inboxRowId = (group: string) => `inbox-${group}`;

/** Each kind's badge on the avatar, as Linear marks a mention with an @. */
const kindGlyphs: Record<InboxNoticeKind, LucideIcon> = {
  assigned: CircleDotIcon,
  reassigned: ArrowRightLeftIcon,
  returned: Undo2Icon,
  overdue: ClockIcon,
  reminder: BellRingIcon,
  due_soon: AlarmClockIcon,
  mentioned: AtSignIcon,
  replied: ReplyIcon,
  commented: MessageSquareIcon,
  decided: CircleCheckIcon,
  job_failed: TriangleAlertIcon,
  export_ready: DownloadIcon,
  import_done: UploadIcon,
  checks_ceiling_raised: ShieldCheckIcon,
  view_matched: LayersIcon,
  no_one_able: UserRoundXIcon,
  self_reminder: CalendarClockIcon,
  delegated: PlaneIcon,
  delegation_ended: PlaneLandingIcon,
};

/**
 * Who caused the notice, on shadcn's 32 px avatar: their initials with the kind's badge at the
 * corner; a notice no person caused, an overdue deadline or a failure, the kind's glyph on a tinted
 * tile, as Linear draws a reminder. Quiet, as Linear's: no outline.
 */
function NoticeMark({ notice }: { notice: InboxNotice }) {
  const Glyph = kindGlyphs[notice.kind];
  const warning =
    notice.kind === "overdue" || notice.kind === "job_failed" || notice.kind === "no_one_able";
  const person = notice.actor?.kind === "member" || notice.actor?.kind === "external_participant";
  return (
    <Avatar aria-hidden className="after:hidden">
      {notice.actor && person ? (
        <>
          <AvatarFallback className="text-xs font-medium">
            {initialsOf(notice.actor.name)}
          </AvatarFallback>
          <AvatarBadge className="bg-background text-muted-foreground group-data-[size=default]/avatar:[&>svg]:size-2.5">
            <Glyph />
          </AvatarBadge>
        </>
      ) : (
        <AvatarFallback
          className={warning ? "bg-warning/15 text-warning" : "bg-brand/10 text-brand"}
        >
          <Glyph className="size-4" />
        </AvatarFallback>
      )}
    </Avatar>
  );
}

type ItemProps = ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;

/** Where a row's link goes: chosen in place beside the list, or, narrower, to its case. */
export type InboxRowLink =
  | {
      to: ".";
      search: <S extends object>(prev: S) => S;
      replace: true;
      resetScroll: false;
    }
  | {
      to: "/projects/$projectSlug/cases/$caseId";
      params: { projectSlug: string; caseId: string };
      search: CaseSearch;
      hash?: string;
      onClick: () => void;
    }
  /** Narrower, the folded reminders open My work, which lists what they remind of. */
  | { to: "/work"; onClick: () => void };

/**
 * The Inbox's rows in the order shown, as Linear's Inbox lists them: each two lines, 55 px, with
 * no control on it at rest or under the pointer. Who caused its notice on the left; then the
 * unread dot, the case's number, led by its Project's key when the reader sees several, and its
 * title, muted once read, and the case's state at the end; under
 * it the engine's reason and how long ago, and for a snoozed row, until when. Each row's menu
 * holds what its keys do.
 */
export function InboxList({
  rows,
  projectKeyMap,
  more,
  chosen,
  linkOf,
  itemProps,
  runOf,
  onExtend,
  actionsOf,
  onMore,
}: {
  rows: InboxRow[];
  /** Each Project's key by its id, when the reader sees several. */
  projectKeyMap: ReadonlyMap<string, ProjectKey>;
  more?: Pages | undefined;
  chosen: string | undefined;
  linkOf: (row: InboxRow) => InboxRowLink;
  itemProps: (id: string) => ItemProps;
  runOf: (id: string) => SelectionRun | undefined;
  onExtend: (id: string) => void;
  actionsOf: (row: InboxRow) => Action[];
  onMore: () => void;
}) {
  if (rows.length === 0 && !more?.hasNextPage) return null;
  const folded = remindersTitle(rows);
  return (
    <section aria-label="Notices" className="pb-2">
      <ListGroup name="Notices" titled={false} layout="inset">
        {rows.map((row) => {
          const props = itemProps(row.id);
          const project = row.case ? projectKeyMap.get(row.case.project_id) : undefined;
          return (
            <RowMenu
              key={row.id}
              label={
                row.case
                  ? caseLabel(row.case.number, project)
                  : isReminders(row)
                    ? folded
                    : "Notice"
              }
              actions={actionsOf(row)}
              render={<li data-active={props["data-active"]} className="relative flex flex-col" />}
            >
              <ListRow
                run={runOf(row.id)}
                className={cn("gap-3", row.main.export && "pr-14")}
                render={
                  <Link
                    {...linkOf(row)}
                    {...props}
                    {...shiftExtends(() => onExtend(row.id))}
                    id={inboxRowId(row.id)}
                    aria-current={row.id === chosen ? "page" : undefined}
                  />
                }
              >
                <ItemMedia>
                  <NoticeMark notice={row.main} />
                </ItemMedia>
                <InboxRowLines row={row} project={project} foldedTitle={folded} />
              </ListRow>
              {/* An export ready downloads from its row, beside the row's own link (RL-1). */}
              {row.main.export && (
                // Above the row's link, which is positioned too and would take the press; centred
                // by flex, not a transform, which a button's own pressed nudge would replace.
                <div className="absolute inset-y-0 right-3 z-10 flex items-center">
                  <ExportDownload exportId={row.main.export.id} compact />
                </div>
              )}
            </RowMenu>
          );
        })}
      </ListGroup>
      <ShowMore pages={more} onMore={onMore} variant="ghost" />
    </section>
  );
}

/**
 * A row's lines: what it is about and why it is here, and until when it is snoozed; at their ends
 * the case's state over how long ago.
 */
function InboxRowLines({
  row,
  project,
  foldedTitle,
}: {
  row: InboxRow;
  project: ProjectKey | undefined;
  foldedTitle: string;
}) {
  const read = !row.unread;
  const standings = useStandings();
  const folded = isReminders(row);
  const said = folded ? remindersWords(remindersSummary(row, standings)) : undefined;
  const now = said ? said.still : standingWords(row.main, standings);
  const also = alsoSaid(row);
  return (
    <>
      <RowContent>
        <RowTitle>
          <UnreadDot unread={row.unread} label="Unread" read="Read" />
          <span
            data-row-title
            className={cn(
              "flex min-w-0 flex-1 items-baseline gap-1.5 font-medium transition-colors duration-150 motion-reduce:transition-none",
              read && "text-muted-foreground",
            )}
          >
            {row.case ? (
              <>
                <CaseNumber number={row.case.number} project={project} />
                <span className="min-w-0 truncate">{row.case.title}</span>
              </>
            ) : (
              <span className="min-w-0 truncate">
                {folded ? foldedTitle : noticeTitle(row.main)}
              </span>
            )}
          </span>
        </RowTitle>
        <RowReason className="flex">
          <span className="min-w-0 truncate">
            {said ? said.count : row.main.reason}
            {now && (
              <>
                <span aria-hidden> · </span>
                <span className="sr-only"> Now: </span>
                {now}
              </>
            )}
          </span>
          {/* Outside the text that is cut, so a long quoted comment never hides it (review S4). */}
          {also && <span className="shrink-0 whitespace-pre"> · {also}</span>}
        </RowReason>
        {row.snoozed_until && (
          <RowReason>
            <ClockIcon aria-hidden className="mr-1 inline size-3 align-middle" />
            Snoozed until {formatSnooze(new Date(row.snoozed_until))}
          </RowReason>
        )}
      </RowContent>
      <RowEnds>
        {row.case && <CaseStateGlyph state={row.case.state} />}
        <RowAge at={row.moved_to_inbox_at} label="on" className="mt-auto" />
      </RowEnds>
    </>
  );
}

/** What a notice about no case is about, its row's title: an export's by its kind, a delegation's by whose it is. */
const noticeTitle = (notice: InboxNotice) => {
  if (notice.kind === "checks_ceiling_raised") return "Check ceiling";
  if (notice.export) return exportKindNames[notice.export.kind];
  if (notice.import) return notice.import.file_name;
  if (notice.kind === "delegated" || notice.kind === "delegation_ended")
    return notice.actor?.name ?? "Away";
  return "OfRecord";
};
