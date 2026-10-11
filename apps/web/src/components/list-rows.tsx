import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@ofrecord/ui/components/item";
import { cn } from "@ofrecord/ui/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { Overdue } from "@/components/status";
import { formatAge, formatDate, formatShortDate } from "@/lib/format";

// The parts the lists of rows share: My work's and a Project's cases, the records, and the Inbox.

/**
 * How a list lays out its rows. `inset`, as Linear's lists are drawn: an 8 px gutter each side and
 * above, no dividers, each row tinted with an 8 px radius under the pointer and on the keys' row
 * (`data-active`). `divided`: full width, divided by lines, the cases' and the records' lists.
 */
const dividedRow =
  "rounded-none px-4 py-2 hover:bg-muted/50 focus-visible:bg-muted data-active:bg-muted";
const rowLayouts = {
  inset: cn(
    "rounded-lg [a]:hover:bg-accent data-active:bg-accent",
    // Selected, a run of rows shares one tint, the accent at 8%, the most that keeps muted text at
    // 4.5:1; the keys' row within it carries an edge in the one accent.
    "data-selected:bg-brand/8 data-selected:hover:bg-brand/8 data-selected:data-active:bg-brand/8",
    "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-brand before:opacity-0 data-selected:data-active:before:opacity-100",
  ),
  // Item tints a link under the pointer by `[a]:hover`, which only the same variant replaces.
  divided: cn(dividedRow, "[a]:hover:bg-muted/50"),
};

/** A list row drawn as a link, divided: the cases and the records; the keys' row marked `data-active`. */
export const rowLink = cn(
  "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
  dividedRow,
);

/**
 * A row as `ListRow` draws it, over shadcn's `Item`, whose border, wrap, padding, and hover it
 * replaces here rather than in `item.tsx`. `lines`: two, as Linear's Inbox and My issues rows, 10 px
 * above and below, the title's line at 13 px and the line that says why at 12 px, 56 px in all, so
 * 44 px and more on a phone too. `run`: where a selected row stands in its run, so the run reads as
 * one block, rounded only at its ends. No control shows on a row, at rest or under the pointer.
 */
const listRowVariants = cva(
  "relative min-w-0 flex-nowrap gap-2 border-0 select-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
  {
    variants: {
      layout: rowLayouts,
      lines: { one: "", two: "px-3 py-2.5" },
      run: {
        none: "",
        alone: "",
        first: "rounded-b-none",
        middle: "rounded-none",
        last: "rounded-t-none",
      },
    },
    defaultVariants: { layout: "inset", lines: "two", run: "none" },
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
  lines,
  run,
  className,
  ...props
}: Omit<ComponentProps<typeof Item>, "size" | "variant"> &
  Omit<VariantProps<typeof listRowVariants>, "run"> & { run?: SelectionRun | undefined }) {
  return (
    <Item
      data-selected={run ? "true" : undefined}
      data-run={run}
      className={listRowVariants({ layout, lines, run: run ?? "none", className })}
      {...props}
    />
  );
}

/**
 * A two-line row's first line: what it is, its title at 13 px. Item's title names `text-sm`, which
 * `cn` cannot know `text-row` replaces, so the size is set on its parts.
 */
export function RowTitle({ className, ...props }: ComponentProps<typeof ItemTitle>) {
  return (
    <ItemTitle
      className={cn("w-full min-w-0 leading-4 font-normal *:text-row", className)}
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
  return <ItemContent className={cn("min-w-0", className)} {...props} />;
}

/** What ends each of a two-line row's lines, one over the other: a mark, an age, a deadline. */
export function RowEnds({ className, ...props }: ComponentProps<typeof ItemActions>) {
  return (
    <ItemActions
      className={cn("shrink-0 flex-col items-end gap-1 self-stretch text-xs", className)}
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
    layout: { inset: "px-2 pt-2", divided: "divide-y border-b" },
  },
  defaultVariants: { layout: "divided" },
});

const listHeadingVariants = cva("text-xs font-medium text-muted-foreground", {
  variants: {
    layout: { inset: "px-5 pt-4 pb-1", divided: "border-b px-4 pt-4 pb-1.5" },
  },
  defaultVariants: { layout: "divided" },
});

/**
 * A group of rows: its heading when `titled`, with how many when `count` says, then its rows, named
 * `name`, as `layout` lays them out (`ListRow`).
 */
export function ListGroup({
  name,
  titled,
  count,
  layout,
  children,
}: {
  name: string;
  titled: boolean;
  count?: number | undefined;
  children: ReactNode;
} & VariantProps<typeof listGroupVariants>) {
  return (
    <>
      {titled && (
        <h2 className={listHeadingVariants({ layout })}>
          {name}
          {count !== undefined && (
            <>
              {" "}
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </h2>
      )}
      <ul aria-label={name} className={listGroupVariants({ layout })}>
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
