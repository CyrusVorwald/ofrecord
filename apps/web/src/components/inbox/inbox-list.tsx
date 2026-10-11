import type { InboxNoticeKind } from "@ofrecord/schemas/lists";
import { ItemMedia } from "@ofrecord/ui/components/item";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
  ArrowRightLeftIcon,
  AtSignIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  type LucideIcon,
  MessageSquareIcon,
  ReplyIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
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
} from "@/components/list-rows";
import { RowMenu } from "@/components/row-menu";
import { type Pages, ShowMore } from "@/components/show-more";
import { CaseStateGlyph } from "@/components/status";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { formatSnooze, type InboxNotice, type InboxRow } from "@/lib/inbox";
import { initialsOf } from "@/lib/owner";

/** The id of the Inbox's row for a group. */
export const inboxRowId = (group: string) => `inbox-${group}`;

/** Each kind's badge on the avatar, as Linear marks a mention with an @. */
const kindGlyphs: Record<InboxNoticeKind, LucideIcon> = {
  assigned: CircleDotIcon,
  reassigned: ArrowRightLeftIcon,
  returned: Undo2Icon,
  overdue: ClockIcon,
  mentioned: AtSignIcon,
  replied: ReplyIcon,
  commented: MessageSquareIcon,
  decided: CircleCheckIcon,
  job_failed: TriangleAlertIcon,
  checks_ceiling_raised: ShieldCheckIcon,
};

/**
 * Who caused the notice, 32 px: their initials with the kind's badge at the corner; a notice no
 * person caused, an overdue deadline or a failure, the kind's glyph on a tinted tile, as Linear
 * draws a reminder.
 */
function NoticeMark({ notice }: { notice: InboxNotice }) {
  const Glyph = kindGlyphs[notice.kind];
  const warning = notice.kind === "overdue" || notice.kind === "job_failed";
  const person = notice.actor?.kind === "member" || notice.actor?.kind === "external_participant";
  if (!notice.actor || !person)
    return (
      <span
        aria-hidden
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-full",
          warning ? "bg-warning/15 text-warning" : "bg-brand/10 text-brand",
        )}
      >
        <Glyph className="size-4" />
      </span>
    );
  return (
    <span aria-hidden className="relative flex size-8 shrink-0">
      <span className="flex size-8 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground">
        {initialsOf(notice.actor.name)}
      </span>
      <span className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full bg-background text-muted-foreground">
        <Glyph className="size-2.5" />
      </span>
    </span>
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
    };

/**
 * The Inbox's rows in the order shown, as Linear's Inbox lists them: each two lines, 55 px, with
 * no control on it at rest or under the pointer. Who caused its notice on the left; then the
 * unread dot, the case's number and title, muted once read, and the case's state at the end; under
 * it the engine's reason and how long ago, and for a snoozed row, until when. Each row's menu
 * holds what its keys do.
 */
export function InboxList({
  rows,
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
  return (
    <section aria-label="Notices" className="pb-2">
      <ListGroup name="Notices" titled={false} layout="inset">
        {rows.map((row) => {
          const props = itemProps(row.id);
          return (
            <RowMenu
              key={row.id}
              label={row.case ? `Case ${row.case.number}` : "Notice"}
              actions={actionsOf(row)}
              render={<li data-active={props["data-active"]} className="flex flex-col" />}
            >
              <ListRow
                run={runOf(row.id)}
                className="gap-3"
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
                <InboxRowLines row={row} />
              </ListRow>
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
function InboxRowLines({ row }: { row: InboxRow }) {
  const read = !row.unread;
  return (
    <>
      <RowContent>
        <RowTitle>
          <UnreadDot unread={row.unread} />
          <span
            className={cn(
              "flex min-w-0 flex-1 items-baseline gap-1.5 font-medium transition-colors duration-150 motion-reduce:transition-none",
              read && "text-muted-foreground",
            )}
          >
            {row.case ? (
              <>
                <span className="shrink-0 tabular-nums">Case {row.case.number}</span>
                <span className="min-w-0 truncate">{row.case.title}</span>
              </>
            ) : (
              <span className="min-w-0 truncate">{noticeTitle(row.main)}</span>
            )}
          </span>
        </RowTitle>
        <RowReason>{row.main.reason}</RowReason>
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

/** The accent's dot before an unread row's title, named for a screen reader; a read row says so too. */
function UnreadDot({ unread }: { unread: boolean }): ReactNode {
  return unread ? (
    <span role="img" aria-label="Unread" className="size-2 shrink-0 rounded-full bg-brand" />
  ) : (
    <span className="sr-only">Read</span>
  );
}

/** What a notice about no case is about, its row's title. */
const noticeTitle = (notice: InboxNotice) =>
  notice.kind === "checks_ceiling_raised" ? "Check ceiling" : "OfRecord";
