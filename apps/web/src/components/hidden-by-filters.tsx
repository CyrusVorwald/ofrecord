import { Button } from "@ofrecord/ui/components/button";
import { XIcon } from "lucide-react";

/**
 * Under the last row of a filtered list, as Linear's "6 issues hidden by filters · Clear Filters":
 * how many rows the filters hide, which answers "is this everything?", and the way to show them.
 * Nothing while the filters hide none, or the list shows none, where its empty state offers the same.
 */
export function HiddenByFilters({
  count,
  shown,
  noun,
  onClear,
}: {
  count: number;
  /** How many rows the list shows; with none, its empty state says it instead. */
  shown?: number;
  /** The rows' noun, one and many: ["case", "cases"]. */
  noun: readonly [string, string];
  onClear: () => void;
}) {
  if (count <= 0 || shown === 0) return null;
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-4 text-sm text-muted-foreground">
      <span>
        <span className="font-medium text-foreground tabular-nums">
          {count} {count === 1 ? noun[0] : noun[1]}
        </span>{" "}
        hidden by filters
      </span>
      <Button variant="ghost" size="sm" touch onClick={onClear}>
        Clear filters
        <XIcon aria-hidden />
      </Button>
    </p>
  );
}
