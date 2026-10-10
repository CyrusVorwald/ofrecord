import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import type { ReactNode } from "react";
import { Overdue } from "@/components/status";
import { formatAge, formatDate, formatShortDate } from "@/lib/format";

// The parts the lists of rows share: My work's and a Project's cases, and the records.

/** A list row drawn as a link: the cases, the assignments, the records; the keys' row marked `data-active`. */
export const rowLink =
  "px-4 py-2 outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[active]:bg-muted";

/** A row that is one line of columns from 768 px, 36 px tall, and 44 px at least on a phone. */
export const rowLine = cn(rowLink, "flex items-center gap-3 text-sm max-md:min-h-11 md:h-9");

/** A group of rows: its heading when `titled`, with how many when `count` says, then its rows, named `name`. */
export function ListGroup({
  name,
  titled,
  count,
  children,
}: {
  name: string;
  titled: boolean;
  count?: number | undefined;
  children: ReactNode;
}) {
  return (
    <>
      {titled && (
        <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
          {name}
          {count !== undefined && (
            <>
              {" "}
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </h2>
      )}
      <ul aria-label={name} className="flex flex-col divide-y border-b empty:hidden">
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

const skeletonColumns = {
  number: "w-20",
  title: "flex-1",
  wide: "w-72 max-md:hidden",
  age: "w-8",
};

/** A list as it loads: `rows` rows of the columns named. */
export function ListSkeleton({
  rows = 4,
  columns,
}: {
  rows?: number;
  columns: (keyof typeof skeletonColumns)[];
}) {
  return (
    <ul aria-busy="true" className="flex flex-col divide-y border-b">
      {Array.from({ length: rows }, (_, n) => n).map((n) => (
        <li key={n} className="flex items-center gap-3 px-4 max-md:min-h-11 md:h-9">
          {columns.map((column) => (
            <Skeleton key={column} className={cn("h-4", skeletonColumns[column])} />
          ))}
        </li>
      ))}
    </ul>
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
