import type { InsightBucket } from "@ofrecord/schemas/insights";
import { addCalendar } from "./dates.ts";
import { byCodeUnit } from "./text.ts";

/**
 * The pure part of an Insight (docs/api-surface.md, Insights): the rows the service read, each with
 * its slice and segment keys and its value, grouped into what a chart draws and a table reads. The
 * percentile is the nearest rank, ⌈p × n⌉, as Process health has always read it.
 */

/** The nearest rank on an ascending list: the value at ⌈p × n⌉; null for none. */
export function percentile(sorted: readonly number[], p: number): number | null {
  return sorted.length ? (sorted[Math.max(Math.ceil(p * sorted.length), 1) - 1] as number) : null;
}

/** One row of an Insight: the groups it falls in, and its hours for a duration. */
export interface InsightItem {
  id: string;
  /** Each slice key the row holds; a row of a field of several values is in each of its groups. */
  groups: readonly string[];
  segment: string | null;
  value: number | null;
}

export interface InsightGroup {
  key: string;
  count: number;
  segments: { key: string; count: number }[];
  /** At each percentile asked, the value; null with no value. */
  percentiles: { p: number; value: number | null }[];
  /** How many rows lie at or under each percentile's value, and over the highest (Linear's "<50%", ">90%"). */
  under: { p: number; count: number }[];
  over: number;
}

const ascending = (a: number, b: number) => a - b;

/** The groups of `items` in `order` (keys not listed follow by code unit), each with its segments in `segmentOrder`. */
export function groupItems(
  items: readonly InsightItem[],
  ps: readonly number[],
  order: { groups?: readonly string[]; segments?: readonly string[] } = {},
): InsightGroup[] {
  const byGroup = new Map<string, InsightItem[]>();
  for (const item of items)
    for (const g of new Set(item.groups)) byGroup.set(g, [...(byGroup.get(g) ?? []), item]);
  const rank = ranked(order.groups);
  return [...byGroup.entries()]
    .sort(([a], [b]) => rank(a, b))
    .map(([key, rows]) => groupOf(key, rows, ps, ranked(order.segments)));
}

/** A comparison that puts `first` in its order before every other key, the rest by code unit. */
function ranked(first: readonly string[] = []) {
  const at = (k: string) => {
    const i = first.indexOf(k);
    return i < 0 ? first.length : i;
  };
  return (a: string, b: string) => at(a) - at(b) || byCodeUnit(a, b);
}

function groupOf(
  key: string,
  rows: InsightItem[],
  ps: readonly number[],
  segmentRank: (a: string, b: string) => number,
): InsightGroup {
  const counts = new Map<string, number>();
  for (const r of rows)
    if (r.segment !== null) counts.set(r.segment, (counts.get(r.segment) ?? 0) + 1);
  const { values, percentiles } = percentilesOf(rows, ps);
  const under = percentiles.map(({ p, value }) => ({
    p,
    count: value === null ? 0 : values.filter((v) => v <= value).length,
  }));
  const top = percentiles.at(-1)?.value ?? null;
  return {
    key,
    count: rows.length,
    segments: [...counts.entries()]
      .sort(([a], [b]) => segmentRank(a, b))
      .map(([k, count]) => ({ key: k, count })),
    percentiles,
    under,
    over: top === null ? 0 : values.filter((v) => v > top).length,
  };
}

/** The items' values in ascending order, and each percentile asked of them. */
function percentilesOf(items: readonly InsightItem[], ps: readonly number[]) {
  const values = items.flatMap((r) => (r.value === null ? [] : [r.value])).sort(ascending);
  return { values, percentiles: ps.map((p) => ({ p, value: percentile(values, p / 100) })) };
}

/** The percentiles of every value at once, for the whole reading's lines. */
export const overall = (items: readonly InsightItem[], ps: readonly number[]) =>
  percentilesOf(items, ps).percentiles;

/** A bucket's start as a local day, `YYYY-MM-DD`. */
type Day = string;

const ymd = (d: Date): Day => d.toISOString().slice(0, 10);
const utcDay = (day: Day) => new Date(`${day}T00:00:00Z`);

/** Each bucket's length in calendar months and days. */
const lengths: Record<InsightBucket, [months: number, days: number]> = {
  day: [0, 1],
  week: [0, 7],
  month: [1, 0],
  quarter: [3, 0],
  year: [12, 0],
};

/** The bucket after `day`'s, by the calendar alone, so a local day steps as the wall clock does. */
export function nextBucket(day: Day, bucket: InsightBucket): Day {
  const [months, days] = lengths[bucket];
  return ymd(addCalendar(utcDay(day), months, days));
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sept",
  "Oct",
  "Nov",
  "Dec",
];

/** A bucket as an axis reads it: "13 Oct", "Week of 13 Oct", "Oct 2026", "Q4 2026", "2026". */
export function bucketLabel(day: Day, bucket: InsightBucket): string {
  const d = utcDay(day);
  const month = months[d.getUTCMonth()] as string;
  const year = d.getUTCFullYear();
  switch (bucket) {
    case "day":
      return `${d.getUTCDate()} ${month}`;
    case "week":
      return `Week of ${d.getUTCDate()} ${month}`;
    case "month":
      return `${month} ${year}`;
    case "quarter":
      return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${year}`;
    default:
      return String(year);
  }
}

/** How many buckets a burn-up may draw, so a long history in days cannot grow without end. */
const MAX_BUCKETS = 400;

/** One step of a burn-up: the bucket, and how many had opened and closed by its end. */
export interface BurnUpPoint {
  key: Day;
  opened: number;
  closed: number;
}

/**
 * The burn-up of rows opened and closed (each the bucket it fell in, or null), from the first
 * bucket any row names to `last`, every bucket in between drawn, each count from the start
 * (Linear's cycle graph, without a target or a prediction: decisions have no scope to finish).
 */
export function burnUp(
  rows: readonly { opened: Day | null; closed: Day | null }[],
  bucket: InsightBucket,
  last: Day,
): BurnUpPoint[] {
  const keys = rows.flatMap((r) => [r.opened, r.closed]).filter((k): k is Day => k !== null);
  if (!keys.length) return [];
  const opened = tally(rows.map((r) => r.opened));
  const closed = tally(rows.map((r) => r.closed));
  const points: BurnUpPoint[] = [];
  let open = 0;
  let shut = 0;
  const first = keys.sort(byCodeUnit)[0] as Day;
  for (let k = first; k <= last && points.length < MAX_BUCKETS; k = nextBucket(k, bucket)) {
    open += opened.get(k) ?? 0;
    shut += closed.get(k) ?? 0;
    points.push({ key: k, opened: open, closed: shut });
  }
  return points;
}

const tally = (keys: (Day | null)[]) => {
  const counts = new Map<Day, number>();
  for (const k of keys) if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
};
