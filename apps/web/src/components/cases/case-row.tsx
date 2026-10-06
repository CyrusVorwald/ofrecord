import type { CaseListItem } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { Overdue, WaitingOnYou } from "@/components/status";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import { caseStateLabels, formatAge, formatDate, formatShortDate } from "@/lib/format";

/**
 * One case (product principle 1): its number and title, its process when the list holds several,
 * its active stages, every open requirement with whom it waits on in the server's words and its
 * deadline, and how long since it last changed. A line from 768 px, wrapping when the
 * requirements do not fit; two lines on a phone, the stages on the first. An ended case is quieter than work in progress.
 */
export function CaseRow({
  row,
  projectSlug,
  showProcess,
  ...props
}: {
  row: CaseListItem;
  projectSlug: string;
  showProcess: boolean;
} & Partial<ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>>) {
  const { summary } = row;
  const ended = row.final_state !== null;
  const requirements = summary.open_requirements;
  // Beside the title from 768 px, and first on the second line below it.
  const marks = caseMarks(row);
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId"
      params={{ projectSlug, caseId: row.id }}
      {...props}
      className="@container flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset md:py-2"
    >
      <span className="relative w-22 shrink-0 text-muted-foreground tabular-nums">
        {/* In the row's gutter, so the dots line up down the list (Linear). */}
        {row.unread_comments > 0 && (
          <span
            role="img"
            aria-label="Unread comments"
            className="absolute top-1/2 -left-3 size-2 -translate-y-1/2 rounded-full bg-primary"
          />
        )}
        Case {row.number}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 @3xl:w-72 @3xl:flex-none">
        <span className={cn("min-w-0 truncate", ended ? "text-muted-foreground" : "font-medium")}>
          {row.title}
        </span>
        {marks && (
          <span className="flex shrink-0 items-baseline gap-1 text-muted-foreground @max-3xl:hidden">
            {marks}
          </span>
        )}
      </span>
      {/* After the title on a phone; from 768 px, after the process, as `order` places it. */}
      <span className="max-w-1/3 shrink-0 truncate text-muted-foreground @max-3xl:empty:hidden @3xl:order-1 @3xl:w-24 @3xl:max-w-none">
        {summary.active_stages.map((stage) => stage.name).join(", ")}
      </span>
      <time
        dateTime={row.updated_at}
        className="shrink-0 text-xs text-muted-foreground tabular-nums @3xl:order-last @3xl:w-8 @3xl:text-right"
      >
        <span aria-hidden>{formatAge(row.updated_at)}</span>
        <span className="sr-only">Last changed {formatDate(row.updated_at)}</span>
      </time>
      {/* On a phone, one line: a requirement that does not fit it whole moves out of view, or ends in an ellipsis when it starts the line. */}
      <span className="relative flex max-h-5 w-full min-w-0 flex-wrap items-baseline gap-x-3 overflow-hidden text-muted-foreground @3xl:contents">
        {marks && <span className="flex items-baseline gap-1 @3xl:hidden">{marks}</span>}
        {showProcess && (
          <span className="@3xl:w-32 @3xl:shrink-0 @3xl:truncate">{row.process_name}</span>
        )}
        <span className="@max-3xl:contents @3xl:order-1 @3xl:flex @3xl:min-w-0 @3xl:flex-1 @3xl:flex-wrap @3xl:items-baseline @3xl:gap-x-4 @3xl:gap-y-0.5">
          {requirements.map((r) => (
            <span key={r.id} className="min-w-0 @max-3xl:truncate">
              <span className="text-foreground">{r.name}</span>
              <Separator />
              <span>{r.waiting_on}</span>
              {r.due_at && (
                <>
                  <Separator />
                  {r.overdue ? (
                    <Overdue />
                  ) : (
                    <span className="tabular-nums">Due {formatShortDate(r.due_at)}</span>
                  )}
                </>
              )}
            </span>
          ))}
        </span>
      </span>
    </Link>
  );
}

/**
 * What sets a case apart in a list: whether it waits on the reader, whether it is overdue where no
 * requirement shown beside it says so, and how it ended; false when none holds.
 */
export function caseMarks(row: CaseListItem, requirementsShown = true) {
  const requirements = row.summary.open_requirements;
  const waitsOnYou = requirements.some((r) => r.waiting_on_you);
  const overdue =
    row.summary.overdue && !(requirementsShown && requirements.some((r) => r.overdue));
  return (
    (waitsOnYou || overdue || row.final_state !== null) && (
      <>
        {waitsOnYou && <WaitingOnYou />}
        {overdue && <Overdue />}
        {row.final_state && <span>{caseStateLabels[row.final_state]}</span>}
      </>
    )
  );
}

/** A quiet dot between the parts of a requirement, a comma to a screen reader. */
function Separator() {
  return (
    <>
      <span aria-hidden> · </span>
      <span className="sr-only">, </span>
    </>
  );
}
