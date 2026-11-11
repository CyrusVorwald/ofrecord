import { cn } from "@ofrecord/ui/lib/utils";
import { formatHours } from "@/lib/format";
import {
  type Insight,
  logScaleOf,
  type Mark,
  markTone,
  percentileName,
  scaleOf,
} from "@/lib/insights";
import { toneOf } from "./tones";

/**
 * A duration, as a dot per row with a line at each percentile (docs/client-architecture.md,
 * Insights; Linear's scatter of issues with "50%" and "95%" lines): a lane per group across a
 * shared scale of hours, the lines over every row drawn through every lane. Hovering a dot names
 * its case and hours; pressing it opens the case at its decision. A lane's name is a button that
 * drills into its rows, so the keyboard reaches every row through the list it opens. Past the
 * 2,000 rows an answer lists, the lanes draw only the lines, since a dot for some rows would
 * misdraw the rest (R2-20).
 */
export function DotChart({
  insight,
  selected,
  onMark,
  onOpen,
  log = false,
}: {
  insight: Insight;
  /** Hours on a log scale, from the reading's own choice. */
  log?: boolean;
  selected: Mark | null;
  onMark: (mark: Mark) => void;
  onOpen: (caseId: string) => void;
}) {
  const values = insight.points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const most = Math.max(0, ...values);
  const scale = log ? logScaleOf(most) : scaleOf(most);
  const at = (hours: number) => `${scale.at(hours) * 100}%`;
  const segmentKey = insight.segment?.key ?? null;
  const order = insight.segments.map((s) => s.key);
  const lines = insight.lines.filter((l) => l.value !== null);
  return (
    <div className="flex flex-col gap-2">
      <div className="relative h-4 text-xs text-muted-foreground" aria-hidden>
        {lines.map((l) => (
          <span
            key={l.p}
            className="absolute -translate-x-1/2 whitespace-nowrap"
            style={{ left: at(l.value as number) }}
          >
            {percentileName(l.p)}
          </span>
        ))}
      </div>
      <ul className="flex flex-col gap-2" aria-label={`${insight.slice?.name ?? "All"}, in hours`}>
        {insight.groups.map((g) => {
          const median = g.percentiles.find((p) => p.p === 50)?.value ?? null;
          return (
            <li key={g.key} className="flex flex-col gap-0.5">
              <button
                type="button"
                aria-pressed={selected?.group === g.key}
                onClick={() => onMark({ group: g.key })}
                className="flex min-h-7 items-center justify-between gap-3 rounded-sm px-1 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent pointer-coarse:min-h-11"
              >
                <span className="truncate">{g.name}</span>
                <span className="tabular-nums text-muted-foreground">
                  {g.count} · median {formatHours(median)}
                </span>
              </button>
              <div className="relative h-5 border-b" aria-hidden>
                {lines.map((l) => (
                  <span
                    key={l.p}
                    className="absolute inset-y-0 border-l border-dashed border-muted-foreground"
                    style={{ left: at(l.value as number) }}
                  />
                ))}
                {(insight.points_truncated ? [] : insight.points)
                  .filter((p) => p.groups.includes(g.key) && p.value !== null)
                  .map((p, i) => (
                    <button
                      key={p.id}
                      type="button"
                      tabIndex={-1}
                      title={`Case ${p.case_number}: ${formatHours(p.value)}`}
                      onClick={() => onOpen(p.case_id)}
                      className={cn(
                        "absolute size-2 -translate-x-1/2 rounded-full opacity-80 hover:opacity-100",
                        toneOf(
                          markTone(segmentKey, p.segment ?? "", order.indexOf(p.segment ?? "")),
                        ).bg,
                      )}
                      style={{ left: at(p.value as number), top: `${4 + ((i * 7) % 9)}px` }}
                    />
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
      {insight.points_truncated && (
        <p className="text-xs text-muted-foreground">
          Too many to draw each one. Add filters to reduce the number of cases.
        </p>
      )}
      <div className="flex justify-between text-xs text-muted-foreground tabular-nums" aria-hidden>
        {scale.ticks.map((t) => (
          <span key={t}>{formatHours(t)}</span>
        ))}
      </div>
    </div>
  );
}
