import { cn } from "@ofrecord/ui/lib/utils";
import { type Insight, type Mark, markTone } from "@/lib/insights";
import { toneOf } from "./tones";

/**
 * A count, as bars (docs/client/lists.md, Insights): a row per group, its name and count,
 * and its bar split by segment in the segment's tone. A row is one button, so the group drills by
 * pointer or keyboard. The bar's parts are only drawn, hidden from assistive technology and not
 * pressable: a segment's rows are reached through its count in the table under it. Laid out
 * across, not up, because the pane is narrow and a requirement's name is long (Linear draws
 * columns in a wider pane). No legend: the table under it names each segment beside its swatch.
 */
export function BarChart({
  insight,
  selected,
  onMark,
}: {
  insight: Insight;
  selected: Mark | null;
  onMark: (mark: Mark) => void;
}) {
  const most = Math.max(1, ...insight.groups.map((g) => g.count));
  const segmentKey = insight.segment?.key ?? null;
  const order = insight.segments.map((s) => s.key);
  return (
    <ul className="flex flex-col gap-1" aria-label={`${insight.slice?.name ?? "All"}, counted`}>
      {insight.groups.map((g) => {
        const chosen = selected?.group === g.key && selected.segment === undefined;
        return (
          <li key={g.key} className="flex flex-col gap-0.5">
            <button
              type="button"
              aria-pressed={chosen}
              onClick={() => onMark({ group: g.key })}
              className="flex min-h-7 items-center justify-between gap-3 rounded-sm px-1 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent pointer-coarse:min-h-11"
            >
              <span className="truncate">{g.name}</span>
              <span className="tabular-nums text-muted-foreground">{g.count}</span>
            </button>
            <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="flex h-full" style={{ width: `${(g.count / most) * 100}%` }}>
                {g.segments.length === 0 ? (
                  <span className={cn("h-full flex-1", toneOf(markTone(null, "", 0)).bg)} />
                ) : (
                  g.segments.map((s) => (
                    <span
                      key={s.key}
                      title={`${s.name}: ${s.count}`}
                      className={cn(
                        "h-full",
                        toneOf(markTone(segmentKey, s.key, order.indexOf(s.key))).bg,
                      )}
                      style={{ width: `${(s.count / g.count) * 100}%` }}
                    />
                  ))
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
