import { cn } from "@ofrecord/ui/lib/utils";
import type { MouseEvent, ReactNode } from "react";
import { Overdue } from "@/components/status";
import { formatAge, formatDate, formatShortDate } from "@/lib/format";

// The parts the lists of rows share: My work's and a Project's cases, and the records.

/** A list row drawn as a link, divided: the cases and the records; the keys' row marked `data-active`. */
export const rowLink =
  "px-4 py-2 outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[active]:bg-muted";

/**
 * The inset list, as Linear's lists are drawn: an 8 px gutter each side and above, no dividers;
 * its rows are `rowInset`, so a run of selected rows reads as one block.
 */
const insetList = "flex flex-col px-2 pt-2 empty:hidden";

/**
 * A row drawn inset in `insetList`: tinted with an 8 px radius under the pointer and on the keys'
 * row (`data-active`); selected (`data-selected`), a run of rows shares one tint, rounded only at the
 * run's ends (`data-first-selected`, `data-last-selected`), and the keys' row within it carries an
 * edge in the one accent. The tint is the accent at 8%, the most that keeps muted text at 4.5:1. No control shows on it, at rest or under the pointer.
 */
const rowInset = cn(
  "relative rounded-lg outline-none select-none",
  "hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-active:bg-accent",
  "data-selected:bg-brand/8 data-selected:hover:bg-brand/8 data-selected:data-active:bg-brand/8 data-selected:not-data-first-selected:rounded-t-none data-selected:not-data-last-selected:rounded-b-none",
  "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-brand before:opacity-0 data-selected:data-active:before:opacity-100",
);

/**
 * Two lines, as Linear's Inbox rows: 10 px above and below, the title's line at 13 px, the line
 * that says why under it at 12 px and muted; 54 px, so 44 px and more on a phone too.
 */
export const rowTwoLine = cn(rowInset, "flex min-w-0 flex-col gap-1 px-3 py-2.5");
/** A two-line row's first line: what it is, its title at 13 px and 500. */
export const rowTitleLine = "flex min-w-0 items-center gap-2 text-row";
/** A two-line row's second line: why it is here, 12 px and muted. */
export const rowReasonLine = "flex min-w-0 items-center gap-2 text-xs text-muted-foreground";

/** Where a row stands in the selection, as `rowInset` draws it: selected, and either end of its run. */
export function selectionMarks(
  selected: ReadonlySet<string>,
  order: readonly string[],
  id: string,
) {
  if (!selected.has(id)) return {};
  const at = order.indexOf(id);
  const before = order[at - 1];
  const after = order[at + 1];
  return {
    // "true", as the selected variant the design system shares reads it.
    "data-selected": "true",
    "data-first-selected": before === undefined || !selected.has(before) ? "" : undefined,
    "data-last-selected": after === undefined || !selected.has(after) ? "" : undefined,
  };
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

/**
 * A group of rows: its heading when `titled`, with how many when `count` says, then its rows, named
 * `name`; divided by lines, or `inset` as `insetList` draws them.
 */
export function ListGroup({
  name,
  titled,
  count,
  inset = false,
  children,
}: {
  name: string;
  titled: boolean;
  count?: number | undefined;
  inset?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {titled && (
        <h2
          className={cn(
            "text-xs font-medium text-muted-foreground",
            inset ? "px-5 pt-4 pb-1" : "border-b px-4 pt-4 pb-1.5",
          )}
        >
          {name}
          {count !== undefined && (
            <>
              {" "}
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </h2>
      )}
      <ul
        aria-label={name}
        className={inset ? insetList : "flex flex-col divide-y border-b empty:hidden"}
      >
        {children}
      </ul>
    </>
  );
}

/**
 * Comments the reader has not read, `count` of them: a dot in the one accent and the count beside
 * it, named "{count} unread"; or, given a `label`, the dot alone, so named. Nothing when none.
 */
export function UnreadMark({
  count,
  label,
  className,
}: {
  count: number;
  label?: string;
  className?: string;
}) {
  return (
    <span className={cn("flex shrink-0 items-center gap-1", className)}>
      {count > 0 && (
        <>
          <span
            role="img"
            aria-label={label ?? `${count} unread`}
            className="size-2 shrink-0 rounded-full bg-brand"
          />
          {!label && (
            <span aria-hidden className="text-xs font-medium text-brand tabular-nums">
              {count}
            </span>
          )}
        </>
      )}
    </span>
  );
}

/** How long ago `at` was, short, and the day in words to a screen reader after `label`. */
export function RowAge({
  at,
  label,
  className,
}: {
  at: string;
  label: "Waiting since" | "Last changed" | "on";
  className?: string;
}) {
  return (
    <time
      dateTime={at}
      className={cn(
        "shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums",
        className,
      )}
    >
      <span aria-hidden>{formatAge(at)}</span>
      <span className="sr-only">
        {label} {formatDate(at)}
      </span>
    </time>
  );
}

/** A deadline as a column: the overdue mark once passed, else its day; the engine's sentence to a screen reader. */
export function DueCell({
  overdue,
  dueAt,
  sentence,
  className,
}: {
  overdue: boolean;
  dueAt: string | null;
  sentence: string | null;
  className?: string;
}) {
  let shown: ReactNode = null;
  if (overdue) shown = <Overdue />;
  else if (dueAt) shown = formatShortDate(dueAt);
  return (
    <span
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
