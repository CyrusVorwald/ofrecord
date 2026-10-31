import type { CaseListItem } from "@ofrecord/schemas";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { RowAge, rowLink, UnreadDot } from "@/components/list-rows";
import { NoOneCanAct, Overdue, WaitingOnYou } from "@/components/status";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import { defaultColumns } from "@/lib/case-list";
import { caseStateLabels } from "@/lib/format";

/**
 * One case (product principle 1): its number and title, its process when the list holds several,
 * its active stages, every open requirement with whom it waits on in the engine's short words and
 * its deadline, and how long since it last changed. A line where the row is 672 px wide or more,
 * so it stays one beside the Insights pane (wave 7, RL-11c), each requirement on one line of its
 * own length, a new one starting a new line only when it does not fit; two lines on a phone, the
 * second the marks, the first requirement, and how many more are open. An ended case is quieter
 * than work in progress.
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
  const shown = shows("open_requirements") ? requirements : [];
  const { marks, compactMarks, phoneMarks } = rowMarks(row, shows);
  // On a record's page a title that repeats the record's name says nothing; the process leads.
  const leadsWithProcess = subject !== undefined && row.title === subject;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId"
      params={{ projectSlug, caseId: row.id }}
      {...props}
      className={cn(
        rowLink,
        // The row standard (VS-1, VS-2): from 768 px 44 px a line, 14 px above and below a 16 px
        // line, and whole lines more where its steps wrap; on a phone at least 44 px. Its meta is
        // 12 px, its title 13 px at 500 from 768 px and 16 px on a phone.
        // Centred on each line from 768 px, as 13 and 12 px text on one baseline would make the
        // line a pixel taller than its 16 px.
        "@container flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs max-md:min-h-11 md:min-h-11 md:items-center md:gap-y-0 md:py-3.5",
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
      {/*
       * The title takes the room the row has (review S6): from 672 px it shares the line with the
       * requirements, at least 10rem, and from 896 px it is 18rem; between, its marks are icons.
       */}
      <span className="flex min-w-0 flex-1 items-baseline gap-2 md:items-center @2xl:min-w-40 @4xl:w-72 @4xl:flex-none">
        <span
          data-row-title
          className={cn(
            "min-w-0 truncate text-base md:text-row",
            ended ? "text-muted-foreground" : "font-medium",
          )}
        >
          {leadsWithProcess ? row.process_name : row.title}
        </span>
        {marks && (
          // A 20 px badge kept within the row's 16 px line, so a mark never makes it taller (VS-1).
          <span className="flex shrink-0 items-baseline gap-1 text-muted-foreground md:-my-0.5 @max-4xl:hidden">
            {marks}
          </span>
        )}
        {compactMarks && (
          <span className="flex shrink-0 items-baseline gap-1 text-muted-foreground md:-my-0.5 @max-2xl:hidden @4xl:hidden">
            {compactMarks}
          </span>
        )}
      </span>
      {/* After the title on a phone; from 672 px of row, after the process, as `order` places it. */}
      {shows("stage") && (
        <span className="max-w-1/3 shrink-0 truncate text-muted-foreground @max-2xl:empty:hidden @2xl:order-1 @2xl:w-24 @2xl:max-w-none">
          {summary.active_stages.map((stage) => stage.name).join(", ")}
        </span>
      )}
      {attributes.map((key) => (
        <span
          key={key}
          className="shrink-0 truncate text-right text-muted-foreground tabular-nums @max-2xl:hidden @2xl:order-2 @2xl:w-28"
        >
          <span className="sr-only">{columnNames[key] ?? "Value"}: </span>
          {values?.[key] ?? ""}
        </span>
      ))}
      {shows("started") && (
        <RowAge
          at={row.started_at}
          label="Started"
          className="@2xl:order-last @2xl:w-8 @2xl:text-right"
        />
      )}
      {shows("updated") && (
        <RowAge
          at={row.updated_at}
          label="Last changed"
          className="@2xl:order-last @2xl:w-8 @2xl:text-right"
        />
      )}
      {/* On a phone, a line for the marks and the process, where either shows. */}
      <span className="flex w-full min-w-0 items-baseline gap-x-3 overflow-hidden text-muted-foreground empty:hidden @2xl:contents">
        {phoneMarks && (
          <span className="flex shrink-0 items-baseline gap-1 @2xl:hidden">{phoneMarks}</span>
        )}
        {showProcess && !leadsWithProcess && (
          <span className="max-w-1/2 shrink-0 truncate @2xl:w-40 @2xl:max-w-none">
            {row.process_name}
          </span>
        )}
      </span>
      {/*
       * Every open requirement from 672 px of row, each on one line of its own; on a phone, a line of its
       * own for the first, whom it waits on, its deadline, and how many more are open.
       */}
      <span className="flex w-full min-w-0 items-baseline gap-x-2 overflow-hidden text-muted-foreground @max-2xl:empty:hidden @2xl:order-1 @2xl:w-auto @2xl:flex-1 @2xl:flex-wrap @2xl:gap-x-4 @2xl:gap-y-0 @2xl:overflow-visible">
        {shown.map((r, i) => (
          <RequirementLine
            key={r.id}
            requirement={r}
            waiting={shows("waiting_on")}
            due={shows("due")}
            className={cn(i > 0 && "@max-2xl:hidden")}
          />
        ))}
        {shown.length > 1 && (
          <span className="shrink-0 tabular-nums @2xl:hidden">
            <span aria-hidden>+{shown.length - 1}</span>
            <span className="sr-only">
              , and {shown.length - 1} more open {shown.length === 2 ? "step" : "steps"}
            </span>
          </span>
        )}
      </span>
    </Link>
  );
}

type OpenRequirement = CaseListItem["summary"]["open_requirements"][number];

/**
 * One open requirement on one line that never wraps inside itself (CL-5): its name, which gives
 * way first, whom it waits on in the engine's short form ("Finance role"), and its deadline or the
 * overdue mark, which keeps its room. The engine's full sentence, and why no one can act where no
 * one can, are its tooltip and what a screen reader hears.
 */
function RequirementLine({
  requirement: r,
  waiting,
  due,
  className,
}: {
  requirement: OpenRequirement;
  waiting: boolean;
  due: boolean;
  className?: string | undefined;
}) {
  const sentence = [
    `${r.name}, ${r.waiting_on}`,
    ...(r.due_text ? (r.overdue ? ["Overdue", r.due_text] : [r.due_text]) : []),
    ...(r.no_one_able_reason ? [r.no_one_able_reason.replace(/\.$/, "")] : []),
  ].join(". ");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              // Narrower than 42rem the deadline takes the next line where whom it waits on leaves it
              // no room, so neither is cut and the day an overdue step was due still shows (IW-5).
              "flex min-w-0 flex-1 flex-wrap items-baseline @2xl:max-w-full @2xl:flex-none @2xl:flex-nowrap @2xl:whitespace-nowrap",
              className,
            )}
          />
        }
      >
        {/*
         * The name keeps up to its share of the line; whom it waits on takes the rest, and where
         * narrower than 42rem wraps rather than being cut (product principle 1).
         */}
        <span className="max-w-1/3 shrink-0 truncate text-foreground @2xl:max-w-64 @2xl:shrink-4">
          {r.name}
        </span>
        {waiting && (
          <>
            <Separator />
            <span aria-hidden className="min-w-0 @2xl:truncate">
              {r.waiting_on_short}
            </span>
            <span className="sr-only">{r.waiting_on}</span>
          </>
        )}
        {r.due_text && due && (
          <span className="shrink-0 whitespace-pre">
            <Separator />
            {r.overdue ? (
              // The day it was due, as Linear's date chip keeps it once past (IW-5).
              <Overdue day={r.due_short} />
            ) : (
              <>
                {/* The short date where the row is narrower than 56rem, as beside Insights. */}
                <span className="tabular-nums @max-4xl:hidden">{r.due_text}</span>
                <span className="tabular-nums @4xl:hidden">
                  <span className="sr-only">Due </span>
                  {r.due_short}
                </span>
              </>
            )}
          </span>
        )}
        {r.no_one_able_reason && <span className="sr-only">. {r.no_one_able_reason}</span>}
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-sm">
        {sentence}.
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * What sets a case apart in a list: whether it waits on the reader, whether no one can act on an
 * open requirement (CL-1), whether it is overdue where no requirement line shown beside it says so,
 * with the day its earliest late step was due (IW-5), and how it ended; false when none holds.
 */
export function caseMarks(
  row: CaseListItem,
  { overdueShown = false, compact = false }: { overdueShown?: boolean; compact?: boolean } = {},
) {
  const requirements = row.summary.open_requirements;
  const waitsOnYou = requirements.some((r) => r.waiting_on_you);
  // The server says why only to whoever manages assignments, who alone sees the mark (CL-1).
  const noOne = requirements.some((r) => r.no_one_able && r.no_one_able_reason !== null);
  const overdue = row.summary.overdue && !overdueShown;
  return (
    (waitsOnYou || noOne || overdue || row.final_state !== null) && (
      <>
        {waitsOnYou && <WaitingOnYou compact={compact} />}
        {noOne && <NoOneCanAct />}
        {overdue && <Overdue day={earliestLate(requirements)} />}
        {row.final_state && <span>{caseStateLabels[row.final_state]}</span>}
      </>
    )
  );
}

/**
 * The row's marks where each shows: beside the title from 672 px of row, as icons between 672 and
 * 896 px, and on a phone's second line. Each leaves Overdue to the requirement lines only where
 * they say it: every line from 672 px of row, the first alone on a phone, and none with the
 * deadline or the requirements hidden (quality sweep K-1).
 */
function rowMarks(row: CaseListItem, shows: (column: string) => boolean) {
  const requirements = row.summary.open_requirements;
  const linesSayDue = shows("open_requirements") && shows("due");
  const wide = { overdueShown: linesSayDue && requirements.some((r) => r.overdue) };
  return {
    marks: caseMarks(row, wide),
    compactMarks: caseMarks(row, { ...wide, compact: true }),
    phoneMarks: caseMarks(row, { overdueShown: linesSayDue && requirements[0]?.overdue === true }),
  };
}

/** The short day of the earliest deadline its open steps have missed; none when none is listed. */
function earliestLate(requirements: readonly OpenRequirement[]): string | null {
  const late = requirements
    .filter((r) => r.overdue && r.due_at)
    // By instant, not by text: two offsets can write one moment differently.
    .sort((a, b) => Date.parse(a.due_at as string) - Date.parse(b.due_at as string));
  return late[0]?.due_short ?? null;
}

/** A quiet dot between the parts of a requirement, a comma to a screen reader. */
function Separator() {
  return (
    <>
      <span aria-hidden className="whitespace-pre">
        {" "}
        ·{" "}
      </span>
      <span className="sr-only">, </span>
    </>
  );
}
