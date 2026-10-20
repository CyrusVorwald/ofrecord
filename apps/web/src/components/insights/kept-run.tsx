import { Button } from "@ofrecord/ui/components/button";
import type { Output } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { Insight } from "@/lib/insights";

export type QueryRun = Output<"get-query-run">;

/** A kept run of the reading shown, and the way to replay it. */
export interface RunActions {
  kept: QueryRun | null;
  /** The last replay's sentence: "Replayed: same 47 rows, same numbers." */
  replayed: string | null;
  replaying: boolean;
  onReplay: () => void;
}

/**
 * The run behind a number that left the screen (docs/client-architecture.md, Insights): "Kept ·
 * Computed 15 Oct 2026, 14:02 UTC by Avery Admin over 47 rows · Replay", shown only once a run is
 * kept, never as noise while browsing (design 3.6, Freshness).
 */
export function KeptRun({ insight, run }: { insight: Insight; run: RunActions }) {
  const kept = run.kept;
  if (!kept || kept.result.result_hash !== insight.result_hash) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span>
        Kept · computed {formatDateTime(kept.computed_at)} by {kept.actor.name} over{" "}
        {kept.row_ids.length} {kept.row_ids.length === 1 ? "row" : "rows"}
      </span>
      <Button
        variant="link"
        size="sm"
        className="h-auto p-0 text-xs"
        disabled={run.replaying}
        onClick={run.onReplay}
      >
        Replay
      </Button>
      {run.replayed && <span className="w-full text-foreground">{run.replayed}</span>}
    </p>
  );
}
