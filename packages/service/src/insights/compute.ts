import {
  bucketLabel,
  burnUp,
  canonical,
  groupItems,
  type InsightGroup,
  kindsOf,
  overall,
  runsOf,
} from "@ofrecord/engine";
import type { Insight, insightQuery } from "@ofrecord/schemas/contracts/insights";
import {
  defaultPercentiles,
  fixedSegments,
  fixedValueWords,
  type InsightBucket,
  isDateField,
  measures,
  segmentOf,
  sliceOf,
  specRefusal,
} from "@ofrecord/schemas/insights";
import { allOf, type QueryField } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListWhere } from "../cases/reads.ts";
import { invalid } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { readAllCases } from "../permissions.ts";
import { scanProcess } from "../processes/history-scan.ts";
import { draftFates } from "../processes/measures.ts";
import type { SqlField } from "../query/compile.ts";
import { coverageOf, queryWhere } from "../query/index.ts";
import { valueNames } from "../query/words.ts";
import type { OperationContext } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
import { type InsightRow, readRows } from "./rows.ts";
import { itemsOf, type Measured, readsHistory, type Valued } from "./values.ts";

/**
 * An Insight (docs/api-surface.md, Insights): the list's case query chooses the Cases, the measure's
 * conditions and a drill choose its rows, slice M's measures give each row its value, and the
 * engine groups them. Read under the caller's session, so a row they cannot read is not counted.
 */

export type InsightInput = z.output<typeof insightQuery>;
type InsightAnswer = z.output<typeof Insight>;

/** How many rows an answer lists behind its marks. */
const MAX_POINTS = 2000;

/** What a reading computed, with the ids it counted and the canonical query it answers. */
export interface Computed {
  insight: Omit<InsightAnswer, "query_hash" | "query_run_id">;
  rowIds: string[];
  spec: Record<string, unknown>;
  specHash: string;
}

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

/** Each field a reading names, resolved in the place's catalog. */
async function prepare(ctx: OperationContext, input: InsightInput, asOf: Date | null) {
  const m = measures[input.measure];
  const list = await caseListWhere(ctx, input.project_id, listOf(input), asOf);
  const own = await queryWhere(ctx, {
    subject: m.subject,
    place: { projectId: input.project_id },
    filters: [
      ...(m.implied ? [{ filter: m.implied, path: ["measure"] }] : []),
      ...(input.drill ? [{ filter: input.drill, path: ["drill"] }] : []),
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
    bucket: (m.chart === "burn_up" ? (input.bucket ?? "week") : dated) as InsightBucket | null,
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

/** The history and Drafts the measure reads beside its rows, for the Cases its rows are on. */
async function measured(
  ctx: OperationContext,
  input: InsightInput,
  rows: InsightRow[],
  at: Date,
): Promise<Measured> {
  const caseIds = [...new Set(rows.map((r) => r.case_id))];
  const window = { from: input.since ? input.since.getTime() : -Infinity, to: at.getTime() };
  const stages = input.stages ?? [];
  const empty = {
    runs: new Map(),
    kindOf: () => undefined,
    versions: new Map(),
    stages,
    window,
    at,
    fates: [],
  };
  if (!caseIds.length) return empty;
  if (input.measure === "draft_outcomes")
    return { ...empty, fates: await draftFates(ctx.tx, caseIds, at) };
  if (!readsHistory(input.measure)) return empty;
  const scan = await scanProcess(ctx.tx, { projectId: input.project_id, asOf: at, caseIds });
  const runs = runsOf(scan);
  return {
    ...empty,
    runs: new Map(runs.map((r) => [r.entries[0]?.case_id as string, r])),
    kindOf: kindsOf(scan.versions),
    versions: scan.versions,
  };
}

/** A key's name when it names nothing: the empty group, yes and no. */
function plainName(field: QueryField, key: string): string | undefined {
  if (key === "") return `No ${field.name.toLowerCase()}`;
  if (field.kind === "yes_no") return key === "true" ? "Yes" : "No";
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
    values: keys.filter((k) => k !== ""),
    catalog: p.list.catalog,
  });
  return new Map(keys.map((k) => [k, plainName(field.field, k) ?? named.get(k) ?? k]));
}

/** The order groups draw in: dates ascending, a fixed list in its order, else the largest first. */
function groupOrder(items: Valued[], field: QueryField | undefined, bucket: InsightBucket | null) {
  const counts = new Map<string, number>();
  for (const i of items) for (const g of i.groups) counts.set(g, (counts.get(g) ?? 0) + 1);
  const keys = [...counts.keys()];
  if (bucket) return keys.sort();
  if (field?.values) return [...field.values, ""];
  return keys.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
}

/** The segments' keys in order: a fixed segment's or a fixed list's, else by size. */
function segmentOrder(items: Valued[], p: Prepared): string[] {
  if (p.m.fixed) return [...fixedSegments[p.m.fixed].values];
  if (p.segment?.field.values) return [...p.segment.field.values, ""];
  const counts = new Map<string, number>();
  for (const i of items)
    if (i.segment !== null) counts.set(i.segment, (counts.get(i.segment) ?? 0) + 1);
  return [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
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

/** Why a reading with nothing in it is empty, when the measure says why. */
function emptyNote(p: Prepared, measure: InsightInput["measure"], total: number): string | null {
  if (p.m.later) return p.m.later;
  if (total > 0) return null;
  if (p.m.chart === "dots")
    return measure === "time_open"
      ? "No requirement of these cases is open, so nothing has a time open."
      : measure === "time_in_stage"
        ? "None of these cases was in the stages chosen."
        : "No person has decided a review or an approval on these cases, so there is no time to decide.";
  return null;
}

/** Computes a reading at `at`, under the caller's session. */
export async function computeInsight(
  ctx: OperationContext,
  query: InsightInput,
  asOf: Date | null,
): Promise<Computed> {
  const at = asOf ?? ctx.now;
  const p = await prepare(ctx, query, asOf);
  const opened = p.m.chart === "burn_up" ? p.fieldOf("opened") : undefined;
  const closed = p.m.chart === "burn_up" ? p.fieldOf("closed") : undefined;
  const rows = await readRows(ctx.tx, {
    subject: p.m.subject,
    where: sql`${p.list.where} AND ${p.own.where}`,
    env: p.list.env,
    slice: p.slice ? { field: p.slice.field, bucket: p.bucket } : null,
    segment: p.segment?.field ?? null,
    burnUp: opened && closed ? { opened, closed, bucket: p.bucket as InsightBucket } : null,
    since: countsBySince(query) ? (query.since ?? null) : null,
  });
  const items = itemsOf(query.measure, rows, await measured(ctx, query, rows, at));
  const ps = [...(query.percentiles ?? defaultPercentiles)];
  const groups = groupItems(items, p.m.chart === "dots" ? ps : [], {
    groups: groupOrder(items, p.slice?.field, p.bucket),
    segments: segmentOrder(items, p),
  });
  const series =
    p.m.chart === "burn_up"
      ? burnUp(
          rows,
          p.bucket as InsightBucket,
          await lastBucket(ctx, at, p.bucket as InsightBucket, p.list.env.timeZone),
        )
      : [];
  return assemble(ctx, { query, p, items, groups, series, ps, asOf, at });
}

/** Whether a count's rows are dated by their own date for a window; a judgement's are by M's window. */
const countsBySince = (query: InsightInput) =>
  ["cases", "requirements", "decided_by_agent", "opened_and_decided"].includes(query.measure);

/** The groups and segments with the names a reader knows them by, the lines, and the number. */
async function named(ctx: OperationContext, a: Assembly) {
  const { p, items, groups } = a;
  const sliceNames = await namesOf(
    ctx,
    p,
    p.slice,
    groups.map((g) => g.key),
    p.m.chart === "burn_up" ? null : p.bucket,
  );
  const segmentKeys = [...new Set(groups.flatMap((g) => g.segments.map((s) => s.key)))];
  const segmentNames = await namesOf(ctx, p, p.segment, segmentKeys, null);
  const lines = p.m.chart === "dots" ? overall(items, a.ps) : [];
  return {
    groups: groups.map((g) => ({
      ...g,
      name: sliceNames.get(g.key) ?? g.key,
      segments: g.segments.map((s) => ({ ...s, name: segmentNames.get(s.key) ?? s.key })),
    })),
    segments: segmentOrder(items, p)
      .filter((k) => segmentKeys.includes(k))
      .map((key) => ({ key, name: segmentNames.get(key) ?? key })),
    lines,
    series: a.series.map((s) => ({ ...s, name: bucketLabel(s.key, p.bucket as InsightBucket) })),
    total: items.length,
    number: p.m.chart === "dots" ? (lines.find((l) => l.p === 50)?.value ?? null) : items.length,
  };
}

interface Assembly {
  query: InsightInput;
  p: Prepared;
  items: Valued[];
  groups: InsightGroup[];
  series: { key: string; opened: number; closed: number }[];
  ps: number[];
  asOf: Date | null;
  at: Date;
}

/** The segment a reading names: the measure's own, or the field chosen. */
const segmentNamed = (p: Prepared) =>
  p.m.fixed
    ? { key: p.m.fixed, name: fixedSegments[p.m.fixed].name }
    : p.segment && { key: p.segment.key, name: p.segment.field.name };

async function assemble(ctx: OperationContext, a: Assembly): Promise<Computed> {
  const { query, p, items } = a;
  const counted =
    p.m.subject === "cases" ? new Set(items.map((i) => i.row.case_id)).size : items.length;
  const coverage = coverageOf(
    p.m.subject,
    counted,
    a.asOf,
    p.list.env.timeZone,
    readsOwnOnly(ctx, query.project_id),
  );
  const rowIds = [...new Set(items.map((i) => i.id))].sort();
  const numbers = await named(ctx, a);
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
      points: items.slice(0, MAX_POINTS).map(pointOf),
      points_truncated: items.length > MAX_POINTS,
      coverage,
      note: emptyNote(p, query.measure, items.length),
      as_of: a.at.toISOString(),
      computed_at: ctx.now.toISOString(),
      result_hash: sha256Hex(canonical({ ...numbers, row_ids: rowIds })),
    },
    rowIds,
    spec,
    specHash: sha256Hex(canonical(spec)),
  };
}

const pointOf = (i: Valued) => ({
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
    drill: query.drill ? (p.own.filters.at(-1) ?? null) : null,
    // Only time in stage reads stages, so every other spec hashes as it did before (CMP-9).
    ...(query.stages?.length ? { stages: [...query.stages].sort() } : {}),
  };
}
