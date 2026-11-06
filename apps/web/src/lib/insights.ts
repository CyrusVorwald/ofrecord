import { CSV_BOM, csvCell } from "@ofrecord/schemas/csv";
import {
  defaultPercentiles,
  type InsightMeasure,
  insightBuckets,
  insightDisplays,
  insightMeasures,
  insightPercentiles,
  measures,
  NO_SLICE,
  segmentOf,
  type semanticValues,
  sliceable,
  sliceOf,
} from "@ofrecord/schemas/insights";
import {
  allOf,
  builtInFields,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
} from "@ofrecord/schemas/query";
import { conditionWords } from "@ofrecord/schemas/query-check";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { type CasesSearch, caseQuery, type ListDisplay, listInput } from "./case-list";
import type { Reading } from "./display";
import { keys } from "./keys";
import { useProcessDefinitions } from "./query-fields";
import { saveText } from "./save-file";

// Insights on a list (docs/client/lists.md, Insights; wave 6): the list's own filter is the
// data set, as Linear's Insights reads the view it opens on, and the reading is the measure, slice,
// segment, bucket, percentiles, and display. The server computes; this module builds the query,
// reads and writes a reading in the address, and turns an answer into what a chart and a table draw.

export type Insight = Output<"get-insight">;
export type InsightInput = Input<"get-insight">;
type Group = Insight["groups"][number];
type Point = Insight["points"][number];

/**
 * What the pane opens on before the reader chooses: how many cases are in each stage, the question
 * everyone has of a list (wave 7, RL-11), as Linear's Insights opens on its issues counted.
 */
export const firstReading: Reading = { measure: "cases", slice: "stage" };

/**
 * The measures in plain groups, as the Measure select offers them (wave 7, RL-11): how many, how
 * fast, what came of them, over time, and the checks on deciding well. A measure with nothing to
 * read yet (`later`) is left out unless the reading already shows it.
 */
const measureGroups: [string, InsightMeasure[]][] = [
  ["Counts", ["cases", "requirements", "decisions"]],
  ["Speed", ["time_to_decide", "time_open", "time_in_stage"]],
  ["Outcomes", ["returns"]],
  ["Over time", ["opened_and_decided"]],
  [
    "Quality checks",
    ["evidence_opened", "draft_outcomes", "decided_by_agent", "sampled_disagreed"],
  ],
];

/**
 * What the deployment makes (`get-meta`'s features): drafts come from the assistant or an outside
 * client, and an agent decides only through an outside client (review N8).
 */
export interface MadeHere {
  drafts: boolean;
  agents: boolean;
}

/** The measures that read what only a deployment that makes it has. */
const needs: Partial<Record<InsightMeasure, keyof MadeHere>> = {
  draft_outcomes: "drafts",
  decided_by_agent: "agents",
};

/**
 * The Measure select's choices, each under its group, the reading's own always among them: a
 * measure with nothing to read yet, or of what this deployment never makes, is left out.
 */
export const measureChoices = (
  shown: InsightMeasure,
  made: MadeHere = { drafts: true, agents: true },
): Choice[] =>
  measureGroups.flatMap(([group, keys]) =>
    keys
      .filter((key) => {
        const need = needs[key];
        return key === shown || (!measures[key].later && (need === undefined || made[need]));
      })
      .map((key) => ({ key, name: measures[key].name, group })),
  );

/**
 * The slices few readers need, under More at the end of the Slice select (RL-11): a case's
 * process version, milestone, and what is connected; a decision's effect, authority, how its
 * decider was identified, its channel, and its policy version.
 */
const specialistSlices = new Set([
  "process_version",
  "milestone",
  "context",
  "context_from",
  "effect",
  "authority",
  "how_identified",
  "channel",
  "policy_version",
]);

const oneOf = <T>(value: unknown, allowed: readonly T[]) =>
  allowed.includes(value as T) ? (value as T) : undefined;
const key = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 60 ? value : undefined;

/** A reading read from untrusted JSON, each part dropped that is not one; none without a measure. */
export function readReading(raw: unknown): Reading | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const measure = oneOf(r.measure, insightMeasures);
  if (!measure) return undefined;
  const percentiles = Array.isArray(r.percentiles)
    ? r.percentiles.filter((p): p is Reading["percentiles"] & number =>
        (insightPercentiles as readonly unknown[]).includes(p),
      )
    : [];
  const stages = Array.isArray(r.stages)
    ? [...new Set(r.stages.filter((st): st is string => key(st) !== undefined))].slice(0, 50)
    : [];
  const parts: Reading = {
    measure,
    slice: key(r.slice),
    segment: key(r.segment),
    bucket: oneOf(r.bucket, insightBuckets),
    percentiles: percentiles.length ? (percentiles as Reading["percentiles"]) : undefined,
    display: oneOf(r.display, insightDisplays),
    log: r.log === true ? true : undefined,
    stages: stages.length && measures[measure].stages ? stages : undefined,
  };
  return Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined)) as Reading;
}

/** A reading as the address carries it: its JSON, base64url, as Linear's `?insights=` is. */
export function encodeReading(reading: Reading): string {
  const bytes = new TextEncoder().encode(JSON.stringify(reading));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** The address's reading, or none where it is not one: an invalid link falls back to the saved reading. */
export function decodeReading(text: string | undefined): Reading | undefined {
  if (!text || text.length > 800) return undefined;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const json = new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    return readReading(JSON.parse(json));
  } catch {
    return undefined;
  }
}

/** `get-insight`'s input: the list's filter as `list-cases` reads it, less its display, and the reading. */
export function insightInput(
  projectId: string,
  search: CasesSearch,
  display: ListDisplay,
  reading: Reading,
): InsightInput {
  const {
    sort: _s,
    sort_attribute: _sa,
    direction: _d,
    group: _g,
    group_attribute: _ga,
    sub_group: _sg,
    sub_group_attribute: _sga,
    columns: _c,
    limit: _l,
    ...list
    // A bar pressed narrows the list, never the reading, so every bar stays (RL-11).
  } = listInput(projectId, { ...search, drill: undefined }, display) as Record<string, unknown>;
  const { display: _shown, log: _log, ...spec } = reading;
  return { ...list, ...spec } as InsightInput;
}

/** The answer to a reading, the last one kept on screen while a changed one is read (Linear's background refresh). */
export function useInsight(input: InsightInput, enabled = true) {
  return useQuery({
    queryKey: keys.insight(input.project_id, input as Record<string, unknown>),
    queryFn: ({ signal }) => apiFetch("get-insight", input, { signal }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/**
 * The stages time in stage may read: every stage of the Project's processes as their current
 * versions define them, by id, each once, named as the first process to define it names it.
 * Read while `enabled`, as the Filter menu reads the requirements.
 */
export function useStageChoices(projectId: string, enabled: boolean): Choice[] {
  const { definitions } = useProcessDefinitions(projectId, enabled);
  const named = new Map<string, string>();
  for (const d of definitions)
    for (const st of d.stages ?? []) if (!named.has(st.id)) named.set(st.id, st.name);
  return [...named].map(([key, name]) => ({ key, name }));
}

/** A choice of a select: a field by key and name, or none, and the group it is listed under. */
export interface Choice {
  key: string;
  name: string;
  group?: string;
}

/** The fields a measure may be sliced or segmented by: its subject's built-in ones, and a Case's Attributes. */
export function choicesOf(
  reading: Reading,
  as: "slice" | "segment",
  attributes: readonly QueryField[] = [],
): Choice[] {
  const m = measures[reading.measure];
  if (m.chart === "burn_up" || (as === "segment" && m.fixed)) return [];
  const own = [...builtInFields[m.subject], ...(m.subject === "cases" ? attributes : [])];
  const fields = own.filter((f) => sliceable(f, as));
  const slice = sliceOf(reading);
  const shown = fields.filter((f) => as === "slice" || f.key !== slice);
  return [
    { key: NO_SLICE, name: as === "slice" ? "No slice" : "No segment" },
    ...shown.filter((f) => !specialistSlices.has(f.key)).map((f) => ({ key: f.key, name: f.name })),
    ...shown
      .filter((f) => specialistSlices.has(f.key))
      .map((f) => ({ key: f.key, name: f.name, group: "More" })),
  ];
}

/** Whether a reading's slice is a date, which is counted by day, week, month, quarter, or year. */
export function isDateSlice(reading: Reading, attributes: readonly QueryField[] = []): boolean {
  const slice = sliceOf(reading);
  const subject = measures[reading.measure].subject;
  const field = [...builtInFields[subject], ...attributes].find((f) => f.key === slice);
  return field?.kind === "date" || field?.kind === "instant";
}

/** The slice and segment a reading shows its select at: its own, else the measure's. */
export const shownSlice = (reading: Reading) => sliceOf(reading) ?? NO_SLICE;
export const shownSegment = (reading: Reading) => segmentOf(reading) ?? NO_SLICE;

/**
 * A reading with one part changed: a new measure starts from its own slice and segment, and a
 * slice that takes the segment's field clears the segment.
 */
export function changeReading(reading: Reading, change: Partial<Reading>): Reading {
  if (change.measure && change.measure !== reading.measure)
    return {
      measure: change.measure,
      ...(reading.display ? { display: reading.display } : {}),
      ...(reading.log ? { log: true } : {}),
      // Time in stage opens on the stage the pane offers first, never on none (CMP-9).
      ...(change.stages?.length && measures[change.measure].stages
        ? { stages: change.stages }
        : {}),
    };
  const next = { ...reading, ...change };
  if (change.slice !== undefined) {
    next.bucket = undefined;
    if (change.slice === shownSegment(reading)) next.segment = NO_SLICE;
  }
  if (next.segment === NO_SLICE && segmentOf({ ...next, segment: undefined }) === null)
    next.segment = undefined;
  return readReading(next) ?? reading;
}

/** The percentiles a reading draws: its own, else the median and the 90th. */
export const percentilesOf = (reading: Reading) => reading.percentiles ?? defaultPercentiles;

/** "Median", "90th": a percentile as the table heads it. */
export const percentileName = (p: number) => (p === 50 ? "Median" : `${p}th`);

/**
 * The colour of a segment's value, as a token: a meaning fixed for timeliness, evidence, returns,
 * and Drafts (Linear's semantic colours), else the categorical series by order.
 */
export function markTone(segment: string | null, value: string, index: number): string {
  const fixed = segment ? tonesBySegment[segment]?.[value] : undefined;
  return fixed ?? series[index % series.length] ?? "chart-1";
}
const series = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"];
/** A tone for each value of each segment whose colour means something, by the schemas' list. */
export type SemanticTones = {
  [S in keyof typeof semanticValues]: Record<(typeof semanticValues)[S][number], string>;
};
/** A tone for every value whose colour means something, which the typecheck holds to the schemas' list. */
const semanticTones = {
  timeliness: {
    on_time: "success",
    late: "destructive",
    overdue: "destructive",
    due_within_day: "warning",
    due_within_week: "chart-caution",
    not_due: "chart-5",
    no_due: "muted-foreground",
  },
  evidence: { opened: "success", named_not_opened: "warning", none_named: "chart-5" },
  returned: { returned: "warning", not_returned: "chart-5" },
  draft_outcome: { sent_as_is: "success", sent_edited: "chart-1", discarded: "chart-5" },
} satisfies SemanticTones;
/** The tones as a segment read from a chart looks them up: by any name, and none for most. */
const tonesBySegment: Record<string, Record<string, string> | undefined> = semanticTones;

/** What a mark stands for: a group, and within it a segment's value. */
export interface Mark {
  group: string;
  segment?: string | undefined;
}

/** The rows behind a mark, from the answer's own points. */
export const pointsOf = (insight: Insight, mark: Mark): Point[] =>
  insight.points.filter(
    (p) =>
      p.groups.includes(mark.group) && (mark.segment === undefined || p.segment === mark.segment),
  );

/**
 * The condition that drills into a mark, when its slice and segment are fields: each is `is any
 * of` its key, as the server reads the group, so the list it gives is exactly the mark's rows. A
 * date bucket, an empty value, or a measure's own segment has none, and is listed from its points.
 */
export function drillOf(insight: Insight, mark: Mark): QueryFilter | null {
  const parts: QueryFilter[] = [];
  const field = (name: Choice | null, value: string) =>
    name && value !== "" ? { field: name.key, op: "any_of" as const, value: [value] } : null;
  if (insight.slice) {
    if (insight.bucket) return null;
    const c = field(insight.slice, mark.group);
    if (!c) return null;
    parts.push(c);
  }
  if (mark.segment !== undefined) {
    if (!insight.segment || measures[insight.measure].fixed) return null;
    const c = field(insight.segment, mark.segment);
    if (!c) return null;
    parts.push(c);
  }
  return parts.length === 1 ? (parts[0] as QueryFilter) : { and: parts };
}

/** The answer as a spreadsheet file's text (RFC 4180, CRLF, a byte-order mark), with its coverage line last, as Linear exports a table. */
export function csvOf(insight: Insight): string {
  const head = [insight.slice?.name ?? "Group", "Count"];
  const rows = insight.groups.map((g) => [g.name, String(g.count), ...extra(insight, g)]);
  const segments = insight.segments.map((s) => s.name);
  if (insight.chart === "dots")
    head.push(
      ...insight.percentiles.map(percentileName),
      ...insight.percentiles.map((p) => `At or under ${percentileName(p).toLowerCase()}`),
      `Over ${percentileName(insight.percentiles.at(-1) ?? 90).toLowerCase()}`,
    );
  else head.push(...segments);
  // The one CSV writer, as the server's files are (eow-c I5): its formula guard and byte-order mark.
  const lines = [head, ...rows].map((r) => r.map((v) => csvCell(v)).join(","));
  return `${CSV_BOM}${[...lines, csvCell(insight.coverage.note)].join("\r\n")}\r\n`;
}

function extra(insight: Insight, g: Group): string[] {
  if (insight.chart === "dots")
    return [
      ...g.percentiles.map((p) => (p.value === null ? "" : String(p.value))),
      ...g.under.map((u) => String(u.count)),
      String(g.over),
    ];
  return insight.segments.map((s) => String(g.segments.find((x) => x.key === s.key)?.count ?? 0));
}

/** A step of 1, 2, or 5 times a power of ten near `rough`, as a chart's axis counts. */
function niceStep(rough: number): number {
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

export interface Scale {
  max: number;
  ticks: number[];
  /** Where a value falls, from 0 to 1 along the axis. */
  at: (value: number) => number;
}

/**
 * A log axis of hours (Linear's default for time since 2026-01): ten times each tick, from a
 * tenth of an hour, so a few slow rows do not crush the many quick ones against the start.
 */
export function logScaleOf(most: number): Scale {
  const top = 10 ** Math.max(0, Math.ceil(Math.log10(Math.max(most, 1))));
  const ticks = [0.1];
  while ((ticks.at(-1) as number) < top) ticks.push((ticks.at(-1) as number) * 10);
  const span = Math.log10(top / 0.1);
  return {
    max: top,
    ticks: ticks.map((t) => Math.round(t * 10) / 10),
    at: (value) => Math.min(1, Math.max(0, Math.log10(Math.max(value, 0.1) / 0.1) / span)),
  };
}

/** An axis from nothing past `most`: its top, a round number, and four steps to it at most. */
export function scaleOf(most: number): Scale {
  const linear = (max: number) => (value: number) => Math.min(1, value / max);
  if (!(most > 0)) return { max: 1, ticks: [0, 1], at: linear(1) };
  const step = niceStep(most / 4);
  const max = Math.ceil(most / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step / 2; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return { max, ticks, at: linear(max) };
}

/**
 * A bar's condition as its chip says it, from the condition alone (review S3, R2-3): "Stage is
 * Review"; a field the list does not know is named by its key, never by another's name.
 */
export function drillWords(
  drill: QueryCondition,
  fieldOf: (key: string) => QueryField | undefined,
  label: (value: string) => string,
): string {
  const field = fieldOf(drill.field);
  if (!field) return `${drill.field} is ${String((drill.value as string[])[0])}`;
  const words = conditionWords(drill, field, label);
  return `${words.field} ${words.op} ${words.value}`;
}

/** The decisions or requirements on the list's cases that a drill keeps: `case matches` the list's filter. */
export const withListCases = (list: QueryFilter | undefined, drill: QueryFilter): QueryFilter =>
  list ? allOf({ field: "case", op: "matches", value: list }, drill) : drill;

/**
 * The list's search as a condition of the case query, as `list-cases` reads it (a whole number is
 * the case's number, anything else is in its title), so a drill into another list keeps it.
 */
export function searchCondition(q: string | undefined): QueryFilter | undefined {
  if (!q) return undefined;
  const text = caseQuery(q);
  return /^\d{1,9}$/.test(text)
    ? { field: "number", op: "is", value: Number(text) }
    : { field: "title", op: "contains", value: text };
}

/**
 * Hands the reader the answer as a file (`csvOf`), whose one byte-order mark the writer puts first,
 * so a spreadsheet reads it as UTF-8 (final review I5; eow-c review 2: no second mark).
 */
export const saveInsightCsv = (name: string, insight: Insight): void =>
  saveText(name, csvOf(insight));
