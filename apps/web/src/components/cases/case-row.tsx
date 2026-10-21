import type { CaseListItem } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { RowAge, rowLink, UnreadDot } from "@/components/list-rows";
import { Overdue, WaitingOnYou } from "@/components/status";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import { defaultColumns } from "@/lib/case-list";
import { caseStateLabels } from "@/lib/format";

/**
 * One case (product principle 1): its number and title, its process when the list holds several,
 * its active stages, every open requirement with whom it waits on in the server's words and its
 * deadline, and how long since it last changed. A line from 768 px, wrapping when the
 * requirements do not fit; two lines on a phone, the stages on the first and the first requirement
 * on the second. An ended case is quieter than work in progress.
 */
export function CaseRow({
  row,
  projectSlug,
  showProcess,
  selectable = false,
  columns = defaultColumns,
  values,
  columnNames = {},
  subject,
  ...props
}: {
  row: CaseListItem;
  projectSlug: string;
  showProcess: boolean;
  /** From 768 px the row leaves room at its start for the checkbox laid over it. */
  selectable?: boolean;
  /** The parts of the row the reader shows (`caseColumns`), and Attributes as `attribute:<id>`. */
  columns?: readonly string[];
  /** The Attribute columns' values, by `attribute:<id>`. */
  values?: Record<string, string> | undefined;
  columnNames?: Record<string, string>;
  /**
   * The name of the record the list is about (a record's Cases panel): a title that only repeats
   * it is left out, and the row leads with its process (wave 7, OBJ-X1).
   */
  subject?: string | undefined;
} & Partial<ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>>) {
  const shows = (column: string) => columns.includes(column);
  const attributes = columns.filter((c) => c.startsWith("attribute:"));
  const { summary } = row;
  const ended = row.final_state !== null;
  const requirements = summary.open_requirements;
  // Beside the title from 768 px, and first on the second line below it.
  const marks = caseMarks(row);
  // On a record's page a title that repeats the record's name says nothing; the process leads.
  const leadsWithProcess = subject !== undefined && row.title === subject;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId"
      params={{ projectSlug, caseId: row.id }}
      {...props}
      className={cn(
        rowLink,
        "@container flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm max-md:min-h-11 md:min-h-9",
        selectable && "md:pl-10",
      )}
    >
      <span
        className={cn(
          "relative shrink-0 text-muted-foreground tabular-nums",
          shows("number") ? "w-22" : "sr-only",
        )}
      >
        {/* In the row's gutter, so the dots line up down the list (Linear). */}
        <UnreadDot
          unread={row.unread_comments > 0}
          label="Unread comments"
          className="absolute top-1/2 -left-3 -translate-y-1/2"
        />
        Case {row.number}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 @3xl:w-72 @3xl:flex-none">
        <span className={cn("min-w-0 truncate", ended ? "text-muted-foreground" : "font-medium")}>
          {leadsWithProcess ? row.process_name : row.title}
        </span>
        {marks && (
          <span className="flex shrink-0 items-baseline gap-1 text-muted-foreground @max-3xl:hidden">
            {marks}
          </span>
        )}
      </span>
      {/* After the title on a phone; from 768 px, after the process, as `order` places it. */}
      {shows("stage") && (
        <span className="max-w-1/3 shrink-0 truncate text-muted-foreground @max-3xl:empty:hidden @3xl:order-1 @3xl:w-24 @3xl:max-w-none">
          {summary.active_stages.map((stage) => stage.name).join(", ")}
        </span>
      )}
      {attributes.map((key) => (
        <span
          key={key}
          className="shrink-0 truncate text-right text-muted-foreground tabular-nums @max-3xl:hidden @3xl:order-2 @3xl:w-28"
        >
          <span className="sr-only">{columnNames[key] ?? "Value"}: </span>
          {values?.[key] ?? ""}
        </span>
      ))}
      {shows("started") && (
        <RowAge
          at={row.started_at}
          label="Started"
          className="@3xl:order-last @3xl:w-8 @3xl:text-right"
        />
      )}
      {shows("updated") && (
        <RowAge
          at={row.updated_at}
          label="Last changed"
          className="@3xl:order-last @3xl:w-8 @3xl:text-right"
        />
      )}
      {/*
       * Narrower than 48rem, the second line: the marks, the process, and the first requirement,
       * whose words wrap rather than hide whom it waits on (product principle 1).
       */}
      <span className="relative flex w-full min-w-0 flex-wrap items-baseline gap-x-3 text-muted-foreground @3xl:contents">
        {marks && <span className="flex shrink-0 items-baseline gap-1 @3xl:hidden">{marks}</span>}
        {showProcess && !leadsWithProcess && (
          <span className="max-w-full @3xl:w-40 @3xl:shrink-0 @3xl:truncate">
            {row.process_name}
          </span>
        )}
        <span className="@max-3xl:contents @3xl:order-1 @3xl:flex @3xl:min-w-0 @3xl:flex-1 @3xl:flex-wrap @3xl:items-baseline @3xl:gap-x-4 @3xl:gap-y-0.5">
          {(shows("open_requirements") ? requirements : []).map((r, i) => (
            // On a phone the overdue mark keeps its room, and the words before it give way.
            <span
              key={r.id}
              className={cn(
                "flex min-w-0 items-baseline",
                // Narrower, the first one's parts flow on the line after the marks.
                i > 0 ? "@max-3xl:hidden" : "@max-3xl:contents",
              )}
            >
              {/* Narrower, the name gives way at the line's end and whom it waits on wraps. */}
              <span className="min-w-0 @max-3xl:contents">
                <span className="@max-3xl:max-w-full @max-3xl:min-w-0 @max-3xl:truncate">
                  <span className="text-foreground">{r.name}</span>
                  {shows("waiting_on") && <Separator />}
                </span>
                {shows("waiting_on") && <span className="@max-3xl:min-w-0">{r.waiting_on}</span>}
              </span>
              {r.due_text && shows("due") && (
                <span className="shrink-0 whitespace-pre">
                  <Separator />
                  {r.overdue ? <Overdue /> : <span className="tabular-nums">{r.due_text}</span>}
                </span>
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
