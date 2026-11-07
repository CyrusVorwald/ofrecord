import { cn } from "@ofrecord/ui/lib/utils";
import { formatHours } from "@/lib/format";
import { type Insight, type Mark, markTone, percentileName } from "@/lib/insights";
import { toneOf } from "./tones";

/**
 * The reading as a table (docs/client/lists.md, Insights), from the same answer as the
 * chart: a row per group with its count, and a column per segment, or for a duration each
 * percentile and how many rows lie over the highest, as Linear's table and CSV count them. A count
 * is a button that drills into its rows. Numbers right-aligned in tabular figures.
 */
export function InsightTable({
  insight,
  selected,
  onMark,
}: {
  insight: Insight;
  selected: Mark | null;
  onMark: (mark: Mark) => void;
}) {
  if (insight.chart === "burn_up") return <BurnUpTable insight={insight} />;
  const dots = insight.chart === "dots";
  const top = insight.percentiles.at(-1) ?? 90;
  const segmentKey = insight.segment?.key ?? null;
  const pick = (mark: Mark) => selected?.group === mark.group && selected.segment === mark.segment;
  return (
    // A table wider than the pane scrolls across, its first column held in place.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by keyboard.
    <section tabIndex={0} aria-label="The reading as a table" className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="sticky left-0 bg-background py-1 pr-2 text-left font-normal">
              {insight.slice?.name ?? "All"}
            </th>
            <Head>Count</Head>
            {dots
              ? [
                  ...insight.percentiles.map((p) => <Head key={p}>{percentileName(p)}</Head>),
                  <Head key="over">Over {percentileName(top).toLowerCase()}</Head>,
                ]
              : insight.segments.map((s, i) => (
                  <Head key={s.key}>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden
                        className={cn(
                          "size-2 rounded-full",
                          toneOf(markTone(segmentKey, s.key, i)).bg,
                        )}
                      />
                      {s.name}
                    </span>
                  </Head>
                ))}
          </tr>
        </thead>
        <tbody>
          {insight.groups.map((g) => (
            <tr key={g.key} className="border-b last:border-b-0">
              <th
                scope="row"
                className="sticky left-0 max-w-40 truncate bg-background py-1 pr-2 text-left font-normal"
              >
                {g.name}
              </th>
              <Count
                value={g.count}
                chosen={pick({ group: g.key })}
                onPress={() => onMark({ group: g.key })}
              />
              {dots
                ? [
                    ...g.percentiles.map((p) => (
                      <td key={p.p} className="py-1 pl-2 text-right whitespace-nowrap tabular-nums">
                        {formatHours(p.value)}
                      </td>
                    )),
                    <td key="over" className="py-1 pl-2 text-right tabular-nums">
                      {g.over}
                    </td>,
                  ]
                : insight.segments.map((s) => {
                    const count = g.segments.find((x) => x.key === s.key)?.count ?? 0;
                    const mark = { group: g.key, segment: s.key };
                    return (
                      <Count
                        key={s.key}
                        value={count}
                        chosen={pick(mark)}
                        onPress={count ? () => onMark(mark) : undefined}
                      />
                    );
                  })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Head({ children }: { children: React.ReactNode }) {
  return (
    <th scope="col" className="py-1 pl-2 text-right font-normal whitespace-nowrap">
      {children}
    </th>
  );
}

/** A count that drills into its rows, or plain where there are none. */
function Count({
  value,
  chosen,
  onPress,
}: {
  value: number;
  chosen: boolean;
  onPress?: (() => void) | undefined;
}) {
  return (
    <td className="py-0.5 pl-2 text-right tabular-nums">
      {onPress ? (
        <button
          type="button"
          aria-pressed={chosen}
          onClick={onPress}
          className="min-h-6 rounded-sm px-1 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          {value}
        </button>
      ) : (
        <span className="px-1">{value}</span>
      )}
    </td>
  );
}

function BurnUpTable({ insight }: { insight: Insight }) {
  return (
    <table className="w-full text-xs">
      <thead className="text-muted-foreground">
        <tr className="border-b">
          <th scope="col" className="py-1 pr-2 text-left font-normal">
            {insight.bucket === "week" ? "Week" : "Period"}
          </th>
          <Head>Opened</Head>
          <Head>Closed</Head>
        </tr>
      </thead>
      <tbody>
        {[...insight.series].reverse().map((s) => (
          <tr key={s.key} className="border-b last:border-b-0">
            <th scope="row" className="py-1 pr-2 text-left font-normal">
              {s.name}
            </th>
            <td className="py-1 pl-2 text-right tabular-nums">{s.opened}</td>
            <td className="py-1 pl-2 text-right tabular-nums">{s.closed}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
