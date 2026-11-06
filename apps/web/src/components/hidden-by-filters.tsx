import { Button } from "@ofrecord/ui/components/button";
import { XIcon } from "lucide-react";
import { counted } from "@/lib/format";

/** Rows a search finds outside the View's own filters, and the way to them (RL-19). */
export interface Beyond {
  count: number;
  /** The View whose filters leave them out: "Active". */
  where: string;
  onShowAll: () => void;
}

/**
 * Under the last row of a filtered list, as Linear's "6 issues hidden by filters · Clear Filters":
 * how many rows the filters hide, which answers "is this everything?", and the way to show them;
 * while a search is typed, how many more it finds outside the View (`beyond`), with Show all.
 * Nothing while neither hides any, or the list shows none, where its empty state offers the same.
 */
export function HiddenByFilters({
  count,
  shown,
  noun,
  onClear,
  beyond,
}: {
  count: number;
  /** How many rows the list shows; with none, its empty state says it instead. */
  shown?: number;
  /** The rows' noun, one and many: ["case", "cases"]. */
  noun: readonly [string, string];
  onClear: () => void;
  beyond?: Beyond | undefined;
}) {
  const more = beyond?.count ?? 0;
  if ((count <= 0 && more <= 0) || shown === 0) return null;
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-4 text-sm text-muted-foreground">
      {count > 0 && (
        <>
          <span>
            <span className="font-medium text-foreground tabular-nums">
              {counted(count, noun[0], noun[1])}
            </span>{" "}
            hidden by filters
          </span>
          <Button variant="ghost" size="sm" touch onClick={onClear}>
            Clear filters
            <XIcon aria-hidden />
          </Button>
        </>
      )}
      {beyond && more > 0 && (
        <>
          <span>
            <span className="font-medium text-foreground tabular-nums">{more} more</span> outside{" "}
            {beyond.where}
          </span>
          <Button variant="ghost" size="sm" touch onClick={beyond.onShowAll}>
            Show all
          </Button>
        </>
      )}
    </p>
  );
}
