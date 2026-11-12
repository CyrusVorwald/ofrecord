import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@ofrecord/ui/components/item";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import { cn } from "@ofrecord/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, MouseEvent, ReactElement, ReactNode } from "react";
import { Overdue } from "@/components/status";
import { useCalendarZone } from "@/hooks/use-calendar-zone";
import { useNow } from "@/hooks/use-now";
import { useReaderTime } from "@/hooks/use-reader-time";
import { formatAge, formatAgo, formatDateTime, formatShortDate } from "@/lib/format";

// The parts the lists of rows share: My work's and a Project's cases, the records, and the Inbox.

/** A list row drawn as a link, divided: the cases and the records; the keys' row marked `data-active`. */
export const rowLink =
  "rounded-none px-4 py-2 outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-active:bg-muted";

/**
 * One row: what it is about first, then quieter, at its end, its case, "Case 12 Harbor Office
 * Supply", so a case's title no longer leads four rows in a row (CL-6).
 */
export const rowClasses = cn(
  rowLink,
  // The row standard (VS-1, VS-2): 44 px, a 16 px line centred from 768 px; the meta 12 px.
  "flex min-h-11 min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs md:flex-nowrap md:items-center md:py-3.5",
);

/**
 * A row as `ListRow` draws it, over shadcn's `Item`, whose border and hover it replaces here rather
 * than in `item.tsx`, as `layout` lays it out. `inset`, as Linear's Inbox and My issues rows: two
 * lines, 12 px above and below, the title's line at 13 px (16 px on a phone) and the line that says why
 * at 12 px, touching, 56 px in all (VS-1a), so 44 px and more on a phone too, tinted with an 8 px radius under the pointer and on the
 * keys' row (`data-active`), and no control at rest or under the pointer. `plain`, the settings'
 * and the other short lists: Item's own padding, tinted muted the same way. `run`: where a selected
 * row stands in its run, so the run reads as one block, rounded only at its ends.
 */
const listRowVariants = cva(
  "relative min-w-0 border-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
  {
    variants: {
      layout: {
        inset: cn(
          // 12 px above and below two 16 px lines that touch, 56 px, and a third line 16 px more,
          // as the row standard's whole lines (VS-1a).
          "flex-nowrap gap-2 px-3 py-3 select-none",
          // The pointer's row half the tint of the keys' row, as Linear's, so the row Enter opens
          // never looks like the one under the pointer.
          "rounded-lg [a]:hover:bg-accent/50 data-active:bg-accent data-active:hover:bg-accent",
          // Selected, a run of rows shares one tint, the accent at 8%, the most that keeps muted
          // text at 4.5:1; the keys' row within it carries an edge in the one accent.
          "data-selected:bg-brand/8 data-selected:hover:bg-brand/8 data-selected:data-active:bg-brand/8",
          "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-brand before:opacity-0 data-selected:data-active:before:opacity-100",
        ),
        // Item tints a link under the pointer by `[a]:hover`, which only the same variant replaces.
        plain: "hover:bg-muted/50 data-active:bg-muted [a]:hover:bg-muted/50",
      },
      run: {
        none: "",
        alone: "",
        first: "rounded-b-none",
        middle: "rounded-none",
        last: "rounded-t-none",
      },
    },
    defaultVariants: { layout: "inset", run: "none" },
  },
);

/** Where a selected row stands in its run of selected rows, as `ListRow` draws it. */
export type SelectionRun = "alone" | "first" | "middle" | "last";

/**
 * A list's row: shadcn's `Item` drawn as `render`, the row's link, with `ItemMedia`, `ItemContent`,
 * and `ItemActions` as its children. Selected, it carries `data-selected` and its place in the run,
 * `data-run`.
 */
export function ListRow({
  layout,
  run,
  className,
  ...props
}: Omit<ComponentProps<typeof Item>, "size" | "variant"> &
  Omit<VariantProps<typeof listRowVariants>, "run"> & { run?: SelectionRun | undefined }) {
  return (
    <Item
      data-selected={run ? "true" : undefined}
      data-run={run}
      className={listRowVariants({ layout, run: run ?? "none", className })}
      {...props}
    />
  );
}

/**
 * The row standard's parts for a list that lays out its own row (VS-1, VS-1a, VS-2): a one-line
 * row, 14 px above and below a 16 px line, 44 px; a two-line row, its title over a line of meta,
 * 12 px above and below, 56 px; each a whole 16 px line more where it says more, and at least 44
 * px on a phone. The title 13 px at 500 from 768 px, 16 px on a phone; meta 12 px, muted.
 */
export const rowStandard = {
  one: "min-h-11 gap-y-0 py-3.5 max-md:py-2.5",
  two: "min-h-14 gap-y-0 py-3 max-md:min-h-11",
  title: "text-base leading-6 font-medium md:text-row md:leading-4",
  meta: "text-xs leading-4 text-muted-foreground",
} as const;

/**
 * A two-line row's first line: what it is, its title at 13 px. Item's title names `text-sm`, which
 * `cn` cannot know `text-row` replaces, so the size is set on its parts.
 */
export function RowTitle({ className, ...props }: ComponentProps<typeof ItemTitle>) {
  return (
    <ItemTitle
      // 16 px on a phone, as every row there is (VS-2), 13 px from 768 px.
      className={cn("w-full min-w-0 leading-4 font-normal *:text-base md:*:text-row", className)}
      {...props}
    />
  );
}

/** A two-line row's second line: why it is here, 12 px and muted, cut at the line's end. */
export function RowReason({ className, ...props }: ComponentProps<typeof ItemDescription>) {
  return <ItemDescription className={cn("truncate text-xs leading-4", className)} {...props} />;
}

/** A row's lines, the room left beside its media and its actions. */
export function RowContent({ className, ...props }: ComponentProps<typeof ItemContent>) {
  return <ItemContent className={cn("min-w-0 gap-0", className)} {...props} />;
}

/** What ends each of a two-line row's lines, one over the other: a mark, an age, a deadline. */
export function RowEnds({ className, ...props }: ComponentProps<typeof ItemActions>) {
  return (
    <ItemActions
      className={cn("shrink-0 flex-col items-end gap-0 self-stretch text-xs", className)}
      {...props}
    />
  );
}

/** Where a row stands in the selection: selected alone, or at either end or within its run. */
export function selectionRun(
  selected: ReadonlySet<string>,
  order: readonly string[],
  id: string,
): SelectionRun | undefined {
  if (!selected.has(id)) return undefined;
  const at = order.indexOf(id);
  const before = order[at - 1];
  const after = order[at + 1];
  const first = before === undefined || !selected.has(before);
  const last = after === undefined || !selected.has(after);
  if (first && last) return "alone";
  if (first) return "first";
  return last ? "last" : "middle";
}

/**
 * A row's link pressed with Shift extends the selection to it rather than opening it, as Linear's
 * do, and never selects the page's text: spread on the link.
 */
export const shiftExtends = (extend: () => void) => ({
  onMouseDown: (event: MouseEvent) => {
    if (event.shiftKey) event.preventDefault();
  },
  onClick: (event: MouseEvent) => {
    if (!event.shiftKey) return;
    event.preventDefault();
    extend();
  },
});

const listGroupVariants = cva("flex flex-col empty:hidden", {
  variants: {
    layout: { inset: "px-2 pt-2", divided: "divide-y border-b", plain: "-mx-3" },
  },
  defaultVariants: { layout: "divided" },
});

const listHeadingVariants = cva("text-xs font-medium text-muted-foreground", {
  variants: {
    layout: { inset: "px-5 pt-4 pb-1", divided: "border-b px-4 pt-4 pb-1.5", plain: "" },
  },
  defaultVariants: { layout: "divided" },
});

/**
 * A group's heading: its name and how many it holds; a sub-group's (`level` 3) sits inside its
 * group's, indented, as Linear's sub-grouped list nests one heading under another.
 */
export function GroupHeading({
  name,
  count,
  note,
  level = 2,
  layout,
  id,
}: {
  name: string;
  /** An id focus may be sent to, as a removal sends it to the group the row went to. */
  id?: string | undefined;
  count?: number | undefined;
  /** Said after the count, quieter: "1 also in another group". */
  note?: string | undefined;
  level?: 2 | 3;
} & VariantProps<typeof listHeadingVariants>) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <Heading
      id={id}
      tabIndex={id ? -1 : undefined}
      className={cn(listHeadingVariants({ layout }), level === 3 && "pt-2 pl-8")}
    >
      {name}
      {count !== undefined && (
        <>
          {" "}
          <span className="tabular-nums">{count}</span>
        </>
      )}
      {note && (
        <>
          {" "}
          <span className="font-normal text-muted-foreground">· {note}</span>
        </>
      )}
    </Heading>
  );
}

/**
 * A group of rows: its heading when `titled`, with how many when `count` says, then its rows, named
 * `name`, as `layout` lays them out (`ListRow`).
 */
export function ListGroup({
  name,
  title = name,
  titled = false,
  count,
  note,
  level = 2,
  layout,
  children,
}: {
  name: string;
  note?: string | undefined;
  /** The heading's words, where they are shorter than the list's name, as a sub-group's are. */
  title?: string;
  titled?: boolean;
  count?: number | undefined;
  level?: 2 | 3;
  children: ReactNode;
} & VariantProps<typeof listGroupVariants>) {
  return (
    <>
      {titled && (
        <GroupHeading name={title} count={count} note={note} level={level} layout={layout} />
      )}
      <ul aria-label={name} className={listGroupVariants({ layout })}>
        {children}
      </ul>
    </>
  );
}

/** A quiet dot between the parts of a row's line, a comma to a screen reader. */
export function Dot() {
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

/**
 * Whom a requirement waits on: the engine's short form shown ("Finance role"), its full sentence
 * heard, and after it, heard too, why no one can act where no one can (wave 7, CL-5).
 */
export function WaitingOn({
  short,
  full,
  reason,
  className,
}: {
  short: string | null;
  full: string | null;
  reason?: string | null | undefined;
  className?: string | undefined;
}) {
  return (
    <>
      <span aria-hidden className={className}>
        {short}
      </span>
      <span className="sr-only">{full}</span>
      {reason && <span className="sr-only">. {reason}</span>}
    </>
  );
}

/** The one accent's dot, named `label`, on a row with something unread; else `read`, unseen. */
export function UnreadDot({
  unread,
  label,
  read,
  className,
}: {
  unread: boolean;
  label: string;
  read?: string;
  className?: string;
}) {
  if (unread)
    return (
      <span
        role="img"
        aria-label={label}
        className={cn("size-2 shrink-0 rounded-full bg-brand", className)}
      />
    );
  return read ? <span className="sr-only">{read}</span> : null;
}

/**
 * How long ago `at` was, short, and the day in words to a screen reader after `label`; the exact
 * time in the reader's zone on hover, as GitHub's relative-time element titles it, led by `label`
 * with `labelled` ("Waiting since 4 Sept 2026, 09:00"), so an age is never read as lateness (IW-5).
 */
export function RowAge({
  at,
  label,
  className,
  labelled = false,
}: {
  at: string;
  label: "Waiting since" | "Last changed" | "Started" | "Returned on" | "on";
  className?: string;
  labelled?: boolean;
}) {
  const now = useNow();
  return (
    <time
      dateTime={at}
      title={labelled ? `${label} ${formatDateTime(at)}` : formatDateTime(at)}
      className={cn(
        "shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums",
        className,
      )}
    >
      <span aria-hidden>{formatAge(at, now)}</span>
      {/* The exact time, as a screen reader hears it, since a title is the pointer's alone. */}
      <span className="sr-only">
        {label} {formatDateTime(at)}
      </span>
    </time>
  );
}

/**
 * When an activity row's act happened, as Linear's feed says it: "2 hours ago", from a week back
 * its date; the exact time in the reader's zone in `<time datetime>`, in a tooltip on hover or
 * focus, and to a screen reader (review S5). `inside` a control that takes focus itself, such as a
 * comment's permalink, it is not a stop of its own, and that control carries `TimeTip`.
 */
export function RelativeTime({
  at,
  className,
  inside = false,
}: {
  at: string;
  className?: string;
  inside?: boolean;
}) {
  const now = useNow();
  const ago = formatAgo(at, now);
  const exact = formatDateTime(at);
  // A screen reader hears the exact time; past a week the row already says its day, so only the time.
  const heard = exact.startsWith(`${ago},`) ? exact.slice(ago.length) : `, ${exact}`;
  const time = (
    <time dateTime={at} tabIndex={inside ? undefined : 0} className={className}>
      {ago}
      <span className="sr-only">{heard}</span>
    </time>
  );
  return inside ? time : <TimeTip at={at}>{time}</TimeTip>;
}

/** The exact time of `at` in a tooltip over `children`, which shows on hover or focus. */
export function TimeTip({ at, children }: { at: string; children: ReactElement }) {
  useReaderTime();
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">{formatDateTime(at)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The day a deadline falls due, as a column shows it ("31 Mar"): the day a deadline that is a day
 * names (`dueOn`), since its instant is the midnight that ends that day; else the day of its
 * instant in the Organization calendar's zone, as its sentence names it.
 */
export const dueDay = (dueAt: string | null, dueOn: string | null, zone: string) =>
  dueOn ? formatShortDate(dueOn) : dueAt ? formatShortDate(dueAt, zone) : null;

/**
 * A deadline as a column: its day, after the overdue mark once passed ("Overdue · 31 Mar"); the engine's sentence to a
 * screen reader. A deadline that is a day names it in `dueOn`, since its instant is the midnight
 * that ends the day in the calendar's zone; one that is an instant names its day in the
 * Organization calendar's zone, as its sentence does, and says the zone on hover.
 */
export function DueCell({
  overdue,
  dueAt,
  dueOn = null,
  sentence,
  className,
}: {
  overdue: boolean;
  dueAt: string | null;
  dueOn?: string | null;
  sentence: string | null;
  className?: string;
}) {
  const zone = useCalendarZone();
  const day = dueDay(dueAt, dueOn, zone);
  // Once passed, the day it was due beside the mark (IW-5), and the engine's sentence on hover.
  const shown: ReactNode = overdue ? <Overdue day={day} /> : day;
  const zoneSaid = day ? `Deadlines count in ${zone}` : undefined;
  return (
    <span
      title={overdue && sentence ? `${sentence} ${zoneSaid ?? ""}`.trim() : zoneSaid}
      className={cn("shrink-0 whitespace-nowrap text-muted-foreground tabular-nums", className)}
    >
      {shown && <span aria-hidden={sentence ? true : undefined}>{shown}</span>}
      {sentence && <span className="sr-only">{sentence}</span>}
    </span>
  );
}

/** Rows in runs of one key, in the order shown: a run ends where the key changes. */
export function groupRuns<T>(rows: T[], keyOf: (row: T) => string): { key: string; rows: T[] }[] {
  const runs: { key: string; rows: T[] }[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const last = runs.at(-1);
    if (last?.key === key) last.rows.push(row);
    else runs.push({ key, rows: [row] });
  }
  return runs;
}
