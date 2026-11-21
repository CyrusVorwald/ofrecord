import {
  type InsightBucket,
  type InsightMeasure,
  measures,
  OTHER_GROUP,
} from "@ofrecord/schemas/insights";
import { groupDigits } from "@ofrecord/schemas/number-format";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { allOf, dayStart, type FieldKind, type QueryFilter } from "@ofrecord/schemas/query";
import { addCalendar } from "./dates.ts";
import { nouns } from "./query-sentences.ts";
import { joinNames } from "./text.ts";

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

/**
 * How a slice ordered by size keeps its largest groups (`cap`), and its segments likewise:
 * the rest, the rows with a value none of which is among them, are one group, `OTHER_GROUP`. The
 * empty group is never folded.
 */
export interface Fold {
  groups: boolean;
  segments: boolean;
  cap: number;
}

/**
 * Two strings in code-point order, which is UTF-8's byte order and so Postgres' `COLLATE "C"`;
 * UTF-16 code-unit order differs from it above U+FFFF, where a surrogate sorts before U+E000.
 */
function byCodePoint(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** The keys of `counts` largest first, ties by key in code-point order, as SQL's `COLLATE "C"`. */
export const bySize = (counts: ReadonlyMap<string, number>) =>
  [...counts.keys()].sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || byCodePoint(a, b),
  );

/** How many items hold each key, each item once, the empty key and "Other" left out. */
export function keyCounts(
  items: readonly InsightItem[],
  keysOf: (i: InsightItem) => readonly string[],
) {
  const counts = new Map<string, number>();
  for (const i of items)
    for (const k of new Set(keysOf(i)))
      if (k !== "" && k !== OTHER_GROUP) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

/** The segment of an item as a list of its one key, or none. */
export const segmentKeys = (i: InsightItem) => (i.segment === null ? [] : [i.segment]);

/** Each item with its groups and segment folded to the largest `fold.cap`, the rest "Other". */
export function foldItems(items: readonly InsightItem[], fold: Fold): InsightItem[] {
  const top = (keysOf: (i: InsightItem) => readonly string[]) =>
    new Set(bySize(keyCounts(items, keysOf)).slice(0, fold.cap));
  const groups = fold.groups ? top((i) => i.groups) : null;
  const segments = fold.segments ? top(segmentKeys) : null;
  return items.map((i) => {
    const kept = groups ? i.groups.filter((g) => g === "" || groups.has(g)) : i.groups;
    return {
      ...i,
      groups: kept.length || !i.groups.length ? kept : [OTHER_GROUP],
      segment: segments && i.segment !== null && !segments.has(i.segment) ? OTHER_GROUP : i.segment,
    };
  });
}

/** The groups of `items` in `order` (keys not listed follow by code unit), each with its segments in `segmentOrder`. */
export function groupItems(
  items: readonly InsightItem[],
  ps: readonly number[],
  order: { groups?: readonly string[]; segments?: readonly string[] } = {},
): InsightGroup[] {
  const byGroup = new Map<string, InsightItem[]>();
  for (const item of items)
    for (const g of new Set(item.groups)) {
      const list = byGroup.get(g);
      if (list) list.push(item);
      else byGroup.set(g, [item]);
    }
  const rank = ranked(order.groups);
  return [...byGroup.entries()]
    .sort(([a], [b]) => rank(a, b))
    .map(([key, rows]) => groupOf(key, rows, ps, ranked(order.segments)));
}

/** A comparison that puts `first` in its order before every other key, the rest by code unit. */
export function ranked(first: readonly string[] = []) {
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

/** The noun of a measure's rows: its subject's, or a Draft for what became of Drafts. */
export const rowNoun = (measure: InsightMeasure): readonly [string, string] => {
  const m = measures[measure];
  return m.reads === "drafts" ? ["draft", "drafts"] : nouns[m.subject];
};

/** What a replay found against the stored run, by row id. */
export interface ReplayComparison {
  added: readonly string[];
  unreadable: readonly string[];
  no_longer_match: readonly string[];
  same_numbers: boolean;
}

/**
 * What a replay says (DECISIONS.md, A replay reads as the person replaying): "Replayed: same 1,200
 * cases, same numbers.", or each change plainly in the rows' own noun.
 */
export function replaySentence(
  c: ReplayComparison,
  total: number,
  [one, many]: readonly [string, string],
): string {
  const counted = (n: number) => `${groupDigits(String(n))} ${n === 1 ? one : many}`;
  const verb = (n: number, single: string, plural: string) => (n === 1 ? single : plural);
  const parts: string[] = [];
  const { unreadable: gone, no_longer_match: unmatched, added } = c;
  if (gone.length)
    parts.push(
      `${counted(gone.length)} counted then ${verb(gone.length, "is", "are")} not readable now`,
    );
  if (unmatched.length)
    parts.push(
      `${counted(unmatched.length)} no longer ${verb(unmatched.length, "matches", "match")}`,
    );
  if (added.length)
    parts.push(
      `${counted(added.length)} ${verb(added.length, "matches", "match")} now that did not then`,
    );
  if (parts.length) return `Replayed: ${joinNames(parts)}.`;
  return c.same_numbers
    ? `Replayed: same ${counted(total)}, same numbers.`
    : `Replayed: the same ${many}, but the numbers differ, so how they are counted has changed.`;
}

/**
 * The name of a slice's empty group: "No assignee" for a built-in field, whose name is a common
 * noun; an Attribute keeps its name as its author wrote it, "No Cost Center" (glossary, names keep
 * their author's capitals).
 */
export const emptyGroupName = (field: { name: string; attribute: boolean }) =>
  `No ${field.attribute ? field.name : field.name.toLowerCase()}`;

/** What a drill into a mark needs of the reading: its slice and segment fields, bucket, zone, and keys. */
export interface DrillReading {
  slice: { key: string; kind: FieldKind } | null;
  /** The segment's field, or the measure's own fixed segment. */
  segment: { key: string } | null;
  bucket: InsightBucket | null;
  /** The zone dates count in, where a bucket of instants begins at local midnight. */
  timeZone: string;
  groups: readonly { key: string }[];
  segments: readonly { key: string }[];
}

/** The rows of one key of a field: a value, the empty value, "Other", or a date bucket. */
function keyDrill(
  field: { key: string; kind?: FieldKind },
  key: string,
  shown: readonly { key: string }[],
  bucket: InsightBucket | null,
  timeZone: string,
): QueryFilter {
  if (key === "") return { field: field.key, op: "is_empty" };
  if (key === OTHER_GROUP)
    return {
      and: [
        {
          field: field.key,
          op: "none_of",
          value: shown.map((s) => s.key).filter((k) => k !== "" && k !== OTHER_GROUP),
        },
        { field: field.key, op: "is_not_empty" },
      ],
    };
  if (!bucket) return { field: field.key, op: "any_of", value: [key] };
  const next = nextBucket(key, bucket);
  if (field.kind === "instant")
    return {
      and: [
        { not: { field: field.key, op: "before", value: dayStart(key, timeZone).toISOString() } },
        { field: field.key, op: "before", value: dayStart(next, timeZone).toISOString() },
      ],
    };
  const last = ymd(new Date(utcDay(next).getTime() - 86_400_000));
  return { field: field.key, op: "between", value: [key, last] };
}

/**
 * The filter that keeps exactly the rows behind a mark (Linear's `computeFilters`): a group, a
 * segment, or a group's segment. A value is `is any of`, the empty value `is empty`, a date bucket
 * the range from its start to the next one's in the reading's zone, "Other" none of the groups
 * shown and not empty, and a measure's own segment `is any of` its key, which the service compiles.
 */
export function markDrill(
  reading: DrillReading,
  mark: { group?: string; segment?: string },
): QueryFilter {
  const parts: QueryFilter[] = [];
  if (reading.slice && mark.group !== undefined)
    parts.push(
      keyDrill(reading.slice, mark.group, reading.groups, reading.bucket, reading.timeZone),
    );
  if (reading.segment && mark.segment !== undefined)
    parts.push(keyDrill(reading.segment, mark.segment, reading.segments, null, reading.timeZone));
  return allOf(...parts);
}
