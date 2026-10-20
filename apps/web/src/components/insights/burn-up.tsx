import { cn } from "@ofrecord/ui/lib/utils";
import { type Insight, scaleOf } from "@/lib/insights";
import { toneOf } from "./tones";

/**
 * History, as a burn-up (docs/client-architecture.md, Insights): how many requirements had opened
 * and how many had closed by the end of each bucket, counted from the start, every bucket drawn,
 * as Linear's cycle graph draws scope and completed. No target or prediction: decisions have no
 * scope to finish. The table under it holds every number.
 */
const LINES = [
  { key: "opened", name: "Opened", tone: "chart-5" },
  { key: "closed", name: "Closed", tone: "chart-1" },
] as const;

export function BurnUp({ insight }: { insight: Insight }) {
  const series = insight.series;
  if (series.length === 0) return null;
  const scale = scaleOf(Math.max(...series.map((s) => s.opened)));
  const x = (i: number) => (series.length === 1 ? 50 : (i / (series.length - 1)) * 100);
  const y = (n: number) => 100 - (n / scale.max) * 100;
  const last = series.at(-1);
  return (
    <figure className="flex flex-col gap-1">
      <div className="flex gap-2">
        <div
          className="flex h-32 flex-col-reverse justify-between text-xs text-muted-foreground tabular-nums"
          aria-hidden
        >
          {scale.ticks.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="h-32 flex-1 overflow-visible border-b border-l"
          role="img"
          aria-label={`Opened ${last?.opened ?? 0} and closed ${last?.closed ?? 0} by ${last?.name ?? ""}`}
        >
          {LINES.map((line) => (
            <polyline
              key={line.key}
              fill="none"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              className={cn(toneOf(line.tone).stroke)}
              points={series.map((s, i) => `${x(i)},${y(s[line.key])}`).join(" ")}
            />
          ))}
        </svg>
      </div>
      <figcaption className="flex justify-between gap-2 pl-6 text-xs text-muted-foreground">
        <span>{series[0]?.name}</span>
        <span className="flex gap-3">
          {LINES.map((line) => (
            <span key={line.key} className="flex items-center gap-1">
              <span className={cn("size-2 rounded-full", toneOf(line.tone).bg)} aria-hidden />
              {line.name} {last?.[line.key]}
            </span>
          ))}
        </span>
        <span>{last?.name}</span>
      </figcaption>
    </figure>
  );
}
