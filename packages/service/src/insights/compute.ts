import {
  bucketLabel,
  bySize,
  canonical,
  count,
  type DrillReading,
  emptyGroupName,
  type Fold,
  foldItems,
  groupItems,
  type InsightGroup,
  keyCounts,
  kindsOf,
  markDrill,
  overall,
  ranked,
  runsOf,
  segmentKeys,
} from "@ofrecord/engine";
import type { Insight, insightQuery } from "@ofrecord/schemas/contracts/insights";
import {
  coarserBucket,
  defaultPercentiles,
  fixedSegments,
  fixedValueWords,
  type InsightBucket,
  isDateField,
  MAX_BUCKETS,
  measures,
  OTHER_GROUP,
  segmentOf,
  sliceOf,
  specRefusal,
} from "@ofrecord/schemas/insights";
import {
  allOf,
  attributeRef,
  isAnd,
  isCondition,
  isNot,
  isOr,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
} from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListWhere } from "../cases/reads.ts";
import { databaseCode, invalid, isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { readAllCases } from "../permissions.ts";
import { scanProcess } from "../processes/history-scan.ts";
import type { SqlField } from "../query/compile.ts";
import { coverageOf, queryWhere } from "../query/index.ts";
import { valueNames } from "../query/words.ts";
import type { OperationContext } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
import { type Aggregate, aggregate, type PointRow } from "./aggregate.ts";
import { type RowsQuery, readRows } from "./rows.ts";
import { itemsOf, type Measured, type Valued } from "./values.ts";

/**
 * An Insight (docs/api-surface.md, Insights): the list's case query chooses the Cases, the measure's
 * conditions and a drill choose its rows, and the reading is counted where the rows lie. A measure
 * of rows alone is aggregated in Postgres (`aggregate.ts`); a measure of the history is the engine's,
 * slice M's spans and judgements over the rows' Cases, until the engine stores each span at its
 * closing event. Read under the caller's session, so a row they cannot read is not counted.
 */

export type InsightInput = z.output<typeof insightQuery>;
type InsightAnswer = z.output<typeof Insight>;

/** How many rows an answer lists behind its marks. */
const MAX_POINTS = 2000;

/** What a reading answers and the canonical query it answers: what the server caches. */
export interface Answer {
  insight: Omit<InsightAnswer, "query_hash" | "query_run_id">;
  spec: Record<string, unknown>;
  specHash: string;
}

/** A reading as computed: the answer, and the ids it counted when a run keeps them, never cached. */
export interface Computed extends Answer {
  rowIds: string[] | null;
}

/**
 * The bounds of one reading: each statement's time, how many Cases a measure of the history may read
 * (Linear reads a view over 10,000 issues from its server), and how many groups a slice keeps.
 * The statement limit sits above the pool's lock limit (5 s, `@ofrecord/db`), so a lock wait still
 * ends as a lock wait, "busy", and only a reading that is slow itself is refused as too large.
 */
export interface ReadingLimits {
  timeoutMs: number;
  historyCases: number;
  /** How many groups a slice by size keeps, the rest "Other"; null keeps every group. */
  groups: number | null;
}

const readingLimits: ReadingLimits = {
  timeoutMs: 6_000,
  historyCases: 10_000,
  // No fold yet: the web's drill builds `is any of` the mark's key, so "Other" would list nothing.
  // The web lane sets this to 50 in the change that drills with the engine's `markDrill`.
  groups: null,
};

/** The list's own filter as `caseListWhere` takes it: everything but the reading. */
function listOf(input: InsightInput) {
  const {
    project_id: _p,
    as_of: _a,
    measure: _m,
    slice: _s,
    segment: _g,
    bucket: _b,
    percentiles: _ps,
    since: _since,
    stages: _stages,
    drill: _d,
    ...list
  } = input;
  return list;
}

/** Whether the caller reads only their own Cases in the Project. */
export const readsOwnOnly = (ctx: OperationContext, projectId: string) =>
  !ctx.permissions.project(projectId).has(readAllCases) &&
  !ctx.permissions.organization.has(readAllCases);

/**
 * A drill's conditions on the measure's own segment (Returned, Draft outcome), which is no field of
 * the case query, taken out of the rest: the values they keep, and what is left to compile. Only a
 * top-level `is any of` is read; any other use of the key is refused.
 */
function splitFixed(drill: QueryFilter | undefined, key: string | undefined, name: string) {
  if (!drill || !key) return { rest: drill, values: null, own: [] };
  const named = (f: QueryFilter): f is QueryCondition => isCondition(f) && f.field === key;
  const parts = isAnd(drill) ? drill.and : [drill];
  const own = parts.filter(named);
  const rest = parts.filter((f) => !named(f));
  const mentions = (f: QueryFilter): boolean =>
    named(f) ||
    (isAnd(f) && f.and.some(mentions)) ||
    (isOr(f) && f.or.some(mentions)) ||
    (isNot(f) && mentions(f.not));
  if (own.some((c) => c.op !== "any_of" || !Array.isArray(c.value)) || rest.some(mentions)) {
    const message = `Drill into ${name} with is any of.`;
    throw invalid(message, [{ path: ["drill"], message }]);
  }
  const values = own.length
    ? own.map((c) => c.value as string[]).reduce((kept, v) => kept.filter((x) => v.includes(x)))
    : null;
  return { rest: rest.length ? allOf(...rest) : undefined, values, own };
}

/** Each field a reading names, resolved in the place's catalog. */
async function prepare(ctx: OperationContext, input: InsightInput, asOf: Date | null) {
  const m = measures[input.measure];
  const fixed = m.fixed ? { key: m.fixed, ...fixedSegments[m.fixed] } : null;
  const drill = splitFixed(input.drill, fixed?.key, fixed?.name ?? "");
  const list = await caseListWhere(ctx, input.project_id, listOf(input), asOf);
  const own = await queryWhere(ctx, {
    subject: m.subject,
    place: { projectId: input.project_id },
    filters: [
      ...(m.implied ? [{ filter: m.implied, path: ["measure"] }] : []),
      ...(drill.rest ? [{ filter: drill.rest, path: ["drill"] }] : []),
    ],
    asOf,
    known: { catalog: list.catalog, timeZone: list.env.timeZone },
  });
  const fieldOf = (key: string): SqlField | undefined => {
    const f = list.catalog.fieldOf(m.subject, key);
    return f === "ambiguous" ? undefined : f;
  };
  const refusal = specRefusal(input, fieldOf);
  if (refusal) throw invalid(refusal.message, [{ path: [refusal.path], message: refusal.message }]);
  const keyed = (key: string | null) => {
    const field = key === null ? undefined : fieldOf(key);
    return field && key !== null ? { key: list.catalog.canonical(key), field } : null;
  };
  const slice = keyed(sliceOf(input));
  const segment = m.fixed ? null : keyed(segmentOf(input));
  const dated = slice && isDateField(slice.field) ? (input.bucket ?? "month") : null;
  return {
    m,
    list,
    own,
    fieldOf,
    slice,
    segment,
    /** The values of the measure's own segment a drill keeps, or null for all. */
    fixedValues: drill.values,
    /** The drill as stored: what was compiled, then the conditions on the measure's own segment. */
    drill: input.drill ? allOf(drill.rest ? own.filters.at(-1) : undefined, ...drill.own) : null,
    bucket: (m.chart === "burn_up" ? (input.bucket ?? "week") : dated) as InsightBucket | null,
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

/** One row behind the reading, as the answer lists it. */
type Point = InsightAnswer["points"][number];

/** What either path counted, before the groups are named. */
interface Counted {
  groups: InsightGroup[];
  /** Each segment's rows, for the segments' order by size. */
  segmentSizes: Map<string, number>;
  lines: { p: number; value: number | null }[];
  series: { key: string; opened: number; closed: number }[];
  total: number;
  /** What the coverage counts: the Cases, for a measure of Cases, else the rows. */
  counted: number;
  points: Point[];
  truncated: boolean;
  digest: string;
  rowIds: string[] | null;
}

/** A reading past its statement limit: too large to read quickly, said as Linear says it. */
const tooLarge = () =>
  invalid("This reading is too large to read quickly. Add filters or a shorter window.");

/**
 * Whether an error is a statement this reading's limit cancelled. SQLSTATE 57014 also says an
 * administrator cancelled one, which stays `busyDatabase`'s "busy" (503), as do lock waits (55P03).
 * The two are told apart by the server's English message alone: a server whose `lc_messages` is
 * another language answers a real timeout as "busy" too.
 */
function timedOut(error: unknown) {
  if (databaseCode(error) !== "57014") return false;
  const { message, cause } = error as { message?: string; cause?: { message?: string } };
  return /statement timeout/i.test(`${message ?? ""} ${cause?.message ?? ""}`);
}

/**
 * Computes a reading at `at`, under the caller's session, each statement held to the reading's
 * limit, which is put back after so the rest of the transaction keeps the pool's. With `keep`, the
 * ids it counted come with it, for a run to store.
 */
export async function computeInsight(
  ctx: OperationContext,
  query: InsightInput,
  asOf: Date | null,
  options: { keep?: boolean; limits?: Partial<ReadingLimits> } = {},
): Promise<Computed> {
  const limits = { ...readingLimits, ...options.limits };
  const { setting } = await exactlyOne<{ setting: string }>(
    ctx.tx,
    sql`SELECT current_setting('statement_timeout') AS setting`,
    "statement limit",
  );
  const limit = (value: string) =>
    ctx.tx.execute(sql`SELECT set_config('statement_timeout', ${value}, true)`);
  await limit(`${limits.timeoutMs}ms`);
  // A refusal of the reading's own leaves the transaction open, so the limit is put back for what
  // follows; a database error has aborted it, and nothing more can be sent.
  let aborted = false;
  try {
    return await read(ctx, query, asOf, options.keep ?? false, limits);
  } catch (error) {
    aborted = !isServiceError(error) && databaseCode(error) !== undefined;
    throw timedOut(error) ? tooLarge() : error;
  } finally {
    if (!aborted) await limit(setting);
  }
}

async function read(
  ctx: OperationContext,
  query: InsightInput,
  asOf: Date | null,
  keep: boolean,
  limits: ReadingLimits,
): Promise<Computed> {
  const { p, at, fold, rows } = await readingRows(ctx, query, asOf, limits.groups);
  const ps = [...(query.percentiles ?? defaultPercentiles)];
  const counted = p.m.later
    ? nothing()
    : p.m.reads === "history"
      ? await fromHistory(ctx, { query, p, at, ps, fold, keep, limits })
      : await inSql(ctx, { p, at, rows, fold, keep });
  refuseLongDates(p, counted.groups);
  return assemble(ctx, { query, p, counted, ps, asOf, at });
}

/**
 * A reading's fields resolved, the rows it reads as `rowsSelect` takes them, and how its slice and
 * segments fold to their `cap` largest: a slice by size folds, a date or a fixed list never does,
 * and nothing folds with no cap.
 */
export async function readingRows(
  ctx: OperationContext,
  query: InsightInput,
  asOf: Date | null,
  cap: number | null,
) {
  const at = asOf ?? ctx.now;
  const p = await prepare(ctx, query, asOf);
  const fold: Fold = {
    groups: cap !== null && !!p.slice && !p.bucket && !p.slice.field.values,
    segments: cap !== null && !!p.segment && !p.segment.field.values,
    cap: cap ?? 0,
  };
  return { p, at, fold, rows: rowsQuery(query, p, at, p.m.reads === "drafts") };
}

/** A measure that reads nothing yet (`later`): no statement, an empty answer. */
const nothing = (): Counted => ({
  groups: [],
  segmentSizes: new Map(),
  lines: [],
  series: [],
  total: 0,
  counted: 0,
  points: [],
  truncated: false,
  digest: sha256Hex(""),
  rowIds: null,
});

/** A date slice drawing more buckets than a chart can is refused, naming a coarser bucket. */
function refuseLongDates(p: Prepared, groups: InsightGroup[]) {
  if (!p.bucket || p.m.chart === "burn_up") return;
  if (groups.filter((g) => g.key !== "").length <= MAX_BUCKETS) return;
  const { plural, try: coarser } = coarserBucket[p.bucket];
  throw invalid(`This reading has more than ${MAX_BUCKETS} ${plural}. ${coarser}`);
}

/** A row's own key or segment that is `OTHER_GROUP` cannot be told from "Other". */
function refuseOther(p: Prepared) {
  return invalid(
    `A value of ${p.slice?.field.name ?? p.segment?.field.name ?? "this field"} is the key kept for Other, so this reading cannot be split by it.`,
  );
}

/** What a reading reads of its rows, as `rowsSelect` takes it. */
function rowsQuery(query: InsightInput, p: Prepared, at: Date, drafts: boolean): RowsQuery {
  const opened = p.m.chart === "burn_up" ? p.fieldOf("opened") : undefined;
  const closed = p.m.chart === "burn_up" ? p.fieldOf("closed") : undefined;
  return {
    subject: p.m.subject,
    where: sql`${p.list.where} AND ${p.own.where}`,
    env: p.list.env,
    slice: p.slice ? { field: p.slice.field, bucket: p.bucket } : null,
    segment: p.segment?.field ?? null,
    burnUp: opened && closed ? { opened, closed, bucket: p.bucket as InsightBucket } : null,
    // A count's rows are dated by their own date, a Draft by when it was resolved; the history's
    // measures window by the judgement or the span's end instead.
    since: p.m.reads === "history" ? null : (query.since ?? null),
    ...(drafts ? { drafts: { at, outcomes: p.fixedValues } } : {}),
  };
}

/** The groups and segments' order: dates ascending, a fixed list in its order, else the largest first, "Other" last. */
function orderOf(p: Prepared, groups: InsightGroup[], segmentSizes: Map<string, number>) {
  const sizes = new Map(groups.map((g) => [g.key, g.count]));
  sizes.delete(OTHER_GROUP);
  const groupKeys = p.bucket
    ? [...sizes.keys()].sort()
    : p.slice?.field.values
      ? [...p.slice.field.values, ""]
      : [...bySize(sizes), OTHER_GROUP];
  const segments = p.m.fixed
    ? [...fixedSegments[p.m.fixed].values]
    : p.segment?.field.values
      ? [...p.segment.field.values, ""]
      : [...bySize(segmentSizes), OTHER_GROUP];
  return { groups: groupKeys, segments };
}

/** Groups and their segments sorted in `order`. */
function inOrder(groups: InsightGroup[], order: { groups: string[]; segments: string[] }) {
  const byGroup = ranked(order.groups);
  const bySegment = ranked(order.segments);
  return [...groups]
    .sort((a, b) => byGroup(a.key, b.key))
    .map((g) => ({ ...g, segments: [...g.segments].sort((a, b) => bySegment(a.key, b.key)) }));
}

/** The digest of a reading's rows: SHA-256 of their ids in uuid order joined by commas, as the SQL takes it. */
const digestOf = (ids: readonly string[]) => sha256Hex([...ids].sort().join(","));

/** A measure of the history: the engine's, over the rows and their Cases' history. */
async function fromHistory(
  ctx: OperationContext,
  a: {
    query: InsightInput;
    p: Prepared;
    at: Date;
    ps: number[];
    fold: Fold;
    keep: boolean;
    limits: ReadingLimits;
  },
): Promise<Counted> {
  const { query, p, at } = a;
  const rows = await readRows(ctx.tx, rowsQuery(query, p, at, false));
  const cases = new Set(rows.map((r) => r.case_id));
  // Until the engine stores each span and judgement, the history is read whole for each Case.
  if (cases.size > a.limits.historyCases)
    throw invalid(
      `This reading covers more than ${count(a.limits.historyCases, "case")}. Add filters or a shorter window.`,
    );
  const read = itemsOf(query.measure, rows, await measured(ctx, query, [...cases], at));
  const items = p.fixedValues
    ? read.filter((i) => i.segment !== null && p.fixedValues?.includes(i.segment))
    : read;
  if (items.some((i) => i.groups.includes(OTHER_GROUP) || i.segment === OTHER_GROUP))
    throw refuseOther(p);
  const shown = foldItems(items, a.fold) as Valued[];
  const segmentSizes = keyCounts(shown, segmentKeys);
  const unordered = groupItems(shown, p.m.chart === "dots" ? a.ps : []);
  const ids = [...new Set(items.map((i) => i.id))];
  const sorted = [...shown].sort(
    (x, y) =>
      (y.value ?? -Infinity) - (x.value ?? -Infinity) ||
      y.at.getTime() - x.at.getTime() ||
      (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
  return {
    groups: inOrder(unordered, orderOf(p, unordered, segmentSizes)),
    segmentSizes,
    lines: p.m.chart === "dots" ? overall(items, a.ps) : [],
    series: [],
    total: items.length,
    counted: p.m.subject === "cases" ? new Set(items.map((i) => i.row.case_id)).size : items.length,
    points: sorted.slice(0, MAX_POINTS).map(pointOf),
    truncated: items.length > MAX_POINTS,
    digest: digestOf(ids),
    rowIds: a.keep ? ids.sort() : null,
  };
}

/** The history the measure reads beside its rows, for the Cases its rows are on. */
async function measured(
  ctx: OperationContext,
  input: InsightInput,
  caseIds: string[],
  at: Date,
): Promise<Measured> {
  const window = { from: input.since ? input.since.getTime() : -Infinity, to: at.getTime() };
  const empty = {
    runs: new Map(),
    kindOf: () => undefined,
    stages: input.stages ?? [],
    window,
    at,
  };
  if (!caseIds.length) return empty;
  const scan = await scanProcess(ctx.tx, { projectId: input.project_id, asOf: at, caseIds });
  const runs = runsOf(scan);
  return {
    ...empty,
    runs: new Map(runs.map((r) => [r.entries[0]?.case_id as string, r])),
    kindOf: kindsOf(scan.versions),
  };
}

/** A measure of rows alone, or of the Drafts on them: aggregated in Postgres. */
async function inSql(
  ctx: OperationContext,
  a: { p: Prepared; at: Date; rows: RowsQuery; fold: Fold; keep: boolean },
): Promise<Counted> {
  const { p, at } = a;
  const bucket = p.bucket as InsightBucket;
  const found: Aggregate = await aggregate(ctx.tx, {
    rows: a.rows,
    fold: a.fold,
    points: MAX_POINTS,
    keep: a.keep,
    burnUp:
      p.m.chart === "burn_up"
        ? {
            bucket,
            last: await lastBucket(ctx, at, bucket, p.list.env.timeZone),
            max: MAX_BUCKETS,
          }
        : null,
  });
  if (found.collides) throw refuseOther(p);
  const segmentSizes = new Map(found.segmentSizes.map((s) => [s.key, s.count]));
  const unordered = groupsOf(found.cells);
  const series = found.series;
  return {
    groups: inOrder(unordered, orderOf(p, unordered, segmentSizes)),
    segmentSizes,
    lines: [],
    series,
    total: found.total,
    counted: p.m.subject === "cases" ? found.cases : found.total,
    points: found.points.slice(0, MAX_POINTS).map(sqlPoint),
    truncated: found.points.length > MAX_POINTS,
    digest: found.digest,
    rowIds: found.ids,
  };
}

/** The groups of an aggregate's cells: each group's count, and its segments' counts. */
function groupsOf(cells: Aggregate["cells"]): InsightGroup[] {
  const groups = new Map<string, InsightGroup>();
  for (const c of cells) {
    const g = groups.get(c.key) ?? {
      key: c.key,
      count: 0,
      segments: [],
      percentiles: [],
      under: [],
      over: 0,
    };
    g.count += c.count;
    if (c.segment !== null) g.segments.push({ key: c.segment, count: c.count });
    groups.set(c.key, g);
  }
  return [...groups.values()];
}

/** The bucket the instant falls in, in the zone dates count in: a burn-up's last. */
async function lastBucket(ctx: OperationContext, at: Date, bucket: InsightBucket, zone: string) {
  const row = await exactlyOne<{ day: string }>(
    ctx.tx,
    sql`SELECT to_char(date_trunc(${bucket}, ${at}::timestamptz AT TIME ZONE ${zone}), 'YYYY-MM-DD') AS day`,
    "bucket",
  );
  return row.day;
}

/** The name of a key of a field when it names nothing: the empty group, "Other", yes and no. */
function plainName(field: { key: string; field: QueryField }, key: string): string | undefined {
  if (key === "")
    return emptyGroupName({ name: field.field.name, attribute: attributeRef(field.key) !== null });
  if (key === OTHER_GROUP) return "Other";
  if (field.field.kind === "yes_no") return key === "true" ? "Yes" : "No";
  return undefined;
}

/** Names for the keys of a field as a reader knows them; a date bucket by its label. */
async function namesOf(
  ctx: OperationContext,
  p: Prepared,
  field: { key: string; field: QueryField } | null,
  keys: string[],
  bucket: InsightBucket | null,
): Promise<Map<string, string>> {
  if (!field) return new Map(keys.map((k) => [k, fixedValueWords(k) ?? "All"]));
  if (bucket) return new Map(keys.map((k) => [k, k === "" ? "No date" : bucketLabel(k, bucket)]));
  const named = await valueNames(ctx, {
    subject: p.m.subject,
    field: field.key,
    values: keys.filter((k) => k !== "" && k !== OTHER_GROUP),
    catalog: p.list.catalog,
  });
  return new Map(keys.map((k) => [k, plainName(field, k) ?? named.get(k) ?? k]));
}

interface Assembly {
  query: InsightInput;
  p: Prepared;
  counted: Counted;
  ps: number[];
  asOf: Date | null;
  at: Date;
}

/** The groups and segments with the names a reader knows them by, the lines, and the number. */
async function named(ctx: OperationContext, a: Assembly) {
  const { p, counted } = a;
  const { groups } = counted;
  const sliceNames = await namesOf(
    ctx,
    p,
    p.slice,
    groups.map((g) => g.key),
    p.m.chart === "burn_up" ? null : p.bucket,
  );
  const segmentKeys = [...new Set(groups.flatMap((g) => g.segments.map((s) => s.key)))];
  const segmentNames = await namesOf(ctx, p, p.segment, segmentKeys, null);
  const order = orderOf(p, groups, counted.segmentSizes).segments;
  const segmentRank = ranked(order);
  return {
    groups: groups.map((g) => ({
      ...g,
      name: sliceNames.get(g.key) ?? g.key,
      segments: g.segments.map((s) => ({ ...s, name: segmentNames.get(s.key) ?? s.key })),
    })),
    segments: [...segmentKeys]
      .sort(segmentRank)
      .map((key) => ({ key, name: segmentNames.get(key) ?? key })),
    lines: counted.lines,
    series: counted.series.map((s) => ({
      ...s,
      name: bucketLabel(s.key, p.bucket as InsightBucket),
    })),
    total: counted.total,
    number:
      p.m.chart === "dots" ? (counted.lines.find((l) => l.p === 50)?.value ?? null) : counted.total,
  };
}

/** The segment a reading names: the measure's own, or the field chosen. */
const segmentNamed = (p: Prepared) =>
  p.m.fixed
    ? { key: p.m.fixed, name: fixedSegments[p.m.fixed].name }
    : p.segment && { key: p.segment.key, name: p.segment.field.name };

/** Why a reading with nothing in it is empty, when the measure says why. */
const emptyNote = (p: Prepared, total: number): string | null =>
  p.m.later ?? (total > 0 ? null : (p.m.empty ?? null));

async function assemble(ctx: OperationContext, a: Assembly): Promise<Computed> {
  const { query, p, counted } = a;
  const coverage = coverageOf(
    p.m.subject,
    counted.counted,
    a.asOf,
    p.list.env.timeZone,
    readsOwnOnly(ctx, query.project_id),
  );
  const numbers = await named(ctx, a);
  // The numbers alone are hashed, before each mark's drill is added: a drill is no number.
  const resultHash = sha256Hex(canonical({ ...numbers, rows: counted.digest }));
  const spec = specOf(query, p, a.ps);
  return {
    insight: {
      measure: query.measure,
      subject: p.m.subject,
      chart: p.m.chart,
      slice: p.slice && { key: p.slice.key, name: p.slice.field.name },
      segment: segmentNamed(p),
      bucket: p.bucket,
      percentiles: p.m.chart === "dots" ? a.ps : [],
      ...numbers,
      groups: withDrills(p, numbers),
      points: counted.points,
      points_truncated: counted.truncated,
      coverage,
      note: emptyNote(p, counted.total),
      as_of: a.at.toISOString(),
      computed_at: ctx.now.toISOString(),
      result_hash: resultHash,
    },
    rowIds: counted.rowIds,
    spec,
    specHash: sha256Hex(canonical(spec)),
  };
}

/**
 * Each group and each group's segment with its drill (ruling 8), the engine's `markDrill` from the
 * reading's slice, segment, bucket, zone and the keys it shows, joined with the measure's own
 * conditions (`implied`), so a client drills into any mark,
 * a date bucket, the empty value, "Other" or a measure's own segment, by the server's filter.
 */
function withDrills(p: Prepared, numbers: Awaited<ReturnType<typeof named>>) {
  const reading: DrillReading = {
    slice: p.slice && { key: p.slice.key, kind: p.slice.field.kind },
    segment: segmentNamed(p) || null,
    bucket: p.m.chart === "burn_up" ? null : p.bucket,
    timeZone: p.list.env.timeZone,
    groups: numbers.groups,
    segments: numbers.segments,
  };
  // The measure's own conditions too (time open's open steps, an agent's decisions), so its
  // subject's list with the drill keeps the mark's rows; none of a measure of cases has any.
  const drillOf = (mark: { group: string; segment?: string }) =>
    allOf(p.m.implied, markDrill(reading, mark));
  return numbers.groups.map((g) => ({
    ...g,
    drill: drillOf({ group: g.key }),
    segments: g.segments.map((s) => ({ ...s, drill: drillOf({ group: g.key, segment: s.key }) })),
  }));
}

/** A point of the engine's: its row, its groups once folded, its segment, and its hours. */
const pointOf = (i: Valued): Point => ({
  id: i.id,
  case_id: i.row.case_id,
  case_number: i.row.case_number,
  case_title: i.row.case_title,
  requirement: i.row.requirement_id,
  groups: [...i.groups],
  segment: i.segment,
  value: i.value,
  at: new Date(i.at).toISOString(),
});

/** A point the SQL read: a count's row, which has no value. */
const sqlPoint = (r: PointRow): Point => ({
  id: r.id,
  case_id: r.case_id,
  case_number: r.case_number,
  case_title: r.case_title,
  requirement: r.requirement_id,
  groups: r.keys,
  segment: r.segment,
  value: null,
  at: new Date(r.dated).toISOString(),
});

/** The query as stored and hashed: the list's filter as one tree with Attributes by id, the search, and the reading. */
function specOf(query: InsightInput, p: Prepared, ps: number[]) {
  return {
    project_id: query.project_id,
    filter: allOf(...p.list.filters),
    q: query.q ?? null,
    measure: query.measure,
    slice: p.slice?.key ?? null,
    segment: p.segment?.key ?? null,
    bucket: p.bucket,
    percentiles: p.m.chart === "dots" ? ps : [],
    since: query.since ? query.since.toISOString() : null,
    drill: p.drill,
    // Only time in stage reads stages, so every other spec hashes as it did before (CMP-9).
    ...(query.stages?.length ? { stages: [...query.stages].sort() } : {}),
  };
}
