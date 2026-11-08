import type { RequirementStatus } from "./lists.ts";
import {
  evidenceStates,
  evidenceWords,
  type QueryField,
  type QueryFilter,
  type QuerySubject,
  timelinessValues,
} from "./query.ts";

/**
 * Insights (docs/api-surface.md, Insights; design `analytics-and-views.md`, section 3): a reading of
 * the rows a list's case query keeps, as Linear's Insights reads the issues of the view it opens on.
 * Three words make it: the Measure (what is counted or timed), the Slice (the x axis), and the
 * Segment (the colour). A Slice and a Segment are fields of the case query, so the condition that
 * drills into a bar is the field `is any of` its key. Plain data with no zod, so the browser holds
 * the same measures, refusals, and words as the server; the zod form is in the contract.
 */

/** What a measure draws: counts as bars, durations as a dot per row with percentile lines, history as a burn-up. */
export const chartKinds = ["bars", "dots", "burn_up"] as const;
type ChartKind = (typeof chartKinds)[number];

/** Every measure, as the wire names it. */
export const insightMeasures = [
  "cases",
  "requirements",
  "decisions",
  "time_to_decide",
  "time_open",
  "time_in_stage",
  "returns",
  "draft_outcomes",
  "evidence_opened",
  "decided_by_agent",
  "sampled_disagreed",
  "opened_and_closed",
] as const;
export type InsightMeasure = (typeof insightMeasures)[number];

/**
 * A segment the measure brings itself, whose values are not a field of its rows: whether a Case was
 * returned, or what became of a Draft. Its bars stack by it, and a drill lists the rows behind it.
 */
export const fixedSegments = {
  returned: { name: "Returned", values: ["returned", "not_returned"] },
  draft_outcome: { name: "Draft outcome", values: ["sent_as_is", "sent_edited", "discarded"] },
} as const;
type FixedSegment = keyof typeof fixedSegments;

const fixedSegmentWords: Record<string, string> = {
  returned: "Returned",
  not_returned: "Not returned",
  sent_as_is: "Sent as is",
  sent_edited: "Edited, then sent",
  discarded: "Discarded",
};

export interface MeasureDefinition {
  name: string;
  /** Its one-line definition, the tooltip under its name (Linear's `getMeasureDescription`). */
  description: string;
  subject: Exclude<QuerySubject, "records">;
  chart: ChartKind;
  /** The rows it counts besides the list's: a condition of its subject (Linear's implied filter). */
  implied?: QueryFilter;
  /** The Slice it opens on. */
  slice: string | null;
  /** The Segment it opens on, a field of its subject or one it brings. */
  segment?: string;
  /** Its own segment, fixed. */
  fixed?: FixedSegment;
  /** Whether it reads only a person's review and approval Decisions (slice M's judgements). */
  judgements?: boolean;
  /** Why it reads nothing yet, said under its chart. */
  later?: string;
  /** Whether it reads the stages a spec names, at least one (Linear's time in status). */
  stages?: boolean;
  /**
   * What its rows' values come from, which also says how `since` windows them: the rows alone,
   * each dated by its own date, counted in SQL; the history the engine reads (slice M's spans and
   * judgements), windowed by the judgement or the span's end; or the Drafts on the rows' Cases,
   * dated by when each was resolved.
   */
  reads: "rows" | "history" | "drafts";
  /**
   * Whether its answer changes with the clock alone, with no write: a time to now, a burn-up's
   * newest bucket, or a fate written with no event its readers see (Draft outcomes).
   */
  clock?: true;
  /** What a duration says when it has nothing to time, under its chart. */
  empty?: string;
}

/** The measures (design 3.2), their subject, chart, and the rows they imply. */
export const measures: Record<InsightMeasure, MeasureDefinition> = {
  cases: {
    name: "Cases",
    description: "Number of cases.",
    subject: "cases",
    chart: "bars",
    reads: "rows",
    slice: "state",
  },
  requirements: {
    name: "Steps by due date",
    description: "Number of case steps, by how each stands against its due time.",
    subject: "requirements",
    chart: "bars",
    reads: "rows",
    slice: "requirement",
    segment: "timeliness",
  },
  decisions: {
    name: "Decisions",
    description: "Number of review and approval decisions made by people.",
    subject: "decisions",
    chart: "bars",
    reads: "history",
    slice: "outcome",
    judgements: true,
  },
  time_to_decide: {
    name: "Time to decide",
    description: "Hours from a step opening to a person's decision on it.",
    subject: "decisions",
    chart: "dots",
    reads: "history",
    empty:
      "No person has decided a review or an approval on these cases, so there is no time to decide.",
    slice: "requirement",
    judgements: true,
  },
  time_open: {
    name: "Time open",
    description: "Hours from a step opening to now, for steps still open.",
    subject: "requirements",
    chart: "dots",
    reads: "history",
    clock: true,
    empty: "No step of these cases is open, so nothing has a time open.",
    slice: "requirement",
    implied: {
      field: "status",
      op: "any_of",
      value: ["open", "blocked", "needs_reconfirmation"] satisfies RequirementStatus[],
    },
  },
  // Linear's "Time in status" over the statuses chosen (`measureIssueStates`), as a duration per
  // case: from history, the hours each case spent in any stage chosen (wave 7, CMP-9).
  time_in_stage: {
    name: "Time in stage",
    description:
      "Hours each case spent in the stages chosen, from its history; a case still in one counts to now.",
    subject: "cases",
    chart: "dots",
    reads: "history",
    clock: true,
    empty: "None of these cases was in the stages chosen.",
    slice: "process",
    stages: true,
  },
  returns: {
    name: "Cases returned",
    description:
      "Cases a person's return sent back, of the cases with a review or approval decision.",
    subject: "cases",
    chart: "bars",
    reads: "history",
    slice: "process",
    fixed: "returned",
  },
  draft_outcomes: {
    name: "Assistant drafts",
    description: "Drafts on these cases sent as is, edited and then sent, or discarded.",
    subject: "cases",
    chart: "bars",
    reads: "drafts",
    clock: true,
    slice: "process",
    fixed: "draft_outcome",
  },
  evidence_opened: {
    name: "Evidence opened before deciding",
    description: "Review and approval decisions whose decider opened the evidence they name first.",
    subject: "decisions",
    chart: "bars",
    reads: "history",
    slice: "requirement",
    segment: "evidence",
    judgements: true,
  },
  decided_by_agent: {
    name: "Decided by an agent",
    description: "Decisions an agent made under a permission rule.",
    subject: "decisions",
    chart: "bars",
    reads: "rows",
    slice: "requirement",
    implied: { field: "how_identified", op: "any_of", value: ["agent"] },
  },
  sampled_disagreed: {
    name: "Agent decisions people disagreed with",
    description: "Agent decisions a person reviewed in a sample and would have decided otherwise.",
    subject: "decisions",
    chart: "bars",
    reads: "rows",
    slice: "requirement",
    later: "No agent decision has been sampled yet; sampling comes with agents.",
  },
  opened_and_closed: {
    name: "Steps opened and closed",
    description: "Steps opened and closed over time, each counted from the start.",
    subject: "requirements",
    chart: "burn_up",
    reads: "rows",
    clock: true,
    slice: null,
  },
};

/** A date slice's bucket, Linear's set (Day only for short windows). */
export const insightBuckets = ["day", "week", "month", "quarter", "year"] as const;
export type InsightBucket = (typeof insightBuckets)[number];

/** The percentiles a duration draws; the median and the 90th unless chosen (owner, 2026-10-15). */
export const insightPercentiles = [25, 50, 75, 90, 95] as const;
export type InsightPercentile = (typeof insightPercentiles)[number];
export const defaultPercentiles: readonly InsightPercentile[] = [50, 90];

/** How the answer shows: a graph, a table, or one number, all from the same query. */
export const insightDisplays = ["graph", "table", "number"] as const;

/** A reading: the measure, its slice and segment, a date slice's bucket, the percentiles, and a window's start. */
export interface InsightSpec {
  measure: InsightMeasure;
  slice?: string | undefined;
  segment?: string | undefined;
  bucket?: InsightBucket | undefined;
  percentiles?: readonly number[] | undefined;
  since?: string | Date | undefined;
  /** The stages a measure of time in stage reads, by id. */
  stages?: readonly string[] | undefined;
}

const dateKinds = new Set(["date", "instant"]);
const sliceKinds = new Set(["choice", "person", "reference", "yes_no"]);

/** Whether a field can slice: a closed set, a person, a Record, yes or no, or a date in buckets. */
const slices = (f: Pick<QueryField, "kind">) => sliceKinds.has(f.kind) || dateKinds.has(f.kind);
/**
 * Whether a field can segment: as a slice, but never a date (Linear's `getSegmentsForDimension`),
 * and one value per row, so each bar's parts add up to it.
 */
const segments = (f: Pick<QueryField, "kind" | "many">) => sliceKinds.has(f.kind) && !f.many;
export const isDateField = (f: Pick<QueryField, "kind">) => dateKinds.has(f.kind);

/**
 * Fields of a subject no Insight slices by, though the filter takes them: a Party is tested by its
 * own SQL with no one value per row, and a Case's own Record is one per row. A Delivery failed, a
 * case no one can act on, and following are known only now. Whom a case waits on slices by each
 * Role's pool and each person named (wave 7, RL-11), the keys its filter takes back.
 */
const unsliced = new Set([
  "party",
  "record",
  "delivery_failed",
  "no_one_able",
  "following",
  "case",
]);

/** Whether a built-in or an Attribute field may be the slice or segment of a subject's measure. */
export function sliceable(f: QueryField, as: "slice" | "segment") {
  if (unsliced.has(f.key)) return false;
  return as === "slice" ? slices(f) : segments(f);
}

/** A refusal of a spec, said as the sentence the pane shows, at the part it names. */
export interface SpecRefusal {
  path: "slice" | "segment" | "bucket" | "measure" | "stages";
  message: string;
}

/** A slice that reads every row as one group. */
export const NO_SLICE = "none";

/**
 * The key of the group of rows with a value none of which is among a slice's largest (a reading's
 * cap; Linear's graphs fold into "Other projects"; a date slice and a fixed list never fold). Keys
 * are Postgres text, which may be any string but U+0000; that one is refused by `jsonb` too, so a
 * run could not store it. U+0001 begins this key instead, and a reading whose own key equals it is
 * refused (`otherCollides`), so no answer holds two groups of one key.
 */
export const OTHER_GROUP = "\u0001other";

/** How many buckets a date slice or a burn-up may draw. */
export const MAX_BUCKETS = 400;

/** The bucket a date slice too long for `MAX_BUCKETS` is better counted by, and its plural. */
export const coarserBucket: Record<InsightBucket, { plural: string; try: string }> = {
  day: { plural: "days", try: "Count it by week or month." },
  week: { plural: "weeks", try: "Count it by month or quarter." },
  month: { plural: "months", try: "Count it by quarter or year." },
  quarter: { plural: "quarters", try: "Count it by year." },
  year: { plural: "years", try: "Add a shorter window." },
};

/** The slice a spec reads (null for none): its own, else its measure's. */
export const sliceOf = (spec: InsightSpec): string | null =>
  spec.slice === NO_SLICE ? null : (spec.slice ?? measures[spec.measure].slice);

/** The segment a spec reads (null for `none`): its own, else, while it keeps its measure's slice, the measure's. */
export const segmentOf = (spec: InsightSpec): string | null =>
  spec.segment === NO_SLICE
    ? null
    : (spec.segment ??
      (spec.slice === undefined ? measures[spec.measure].segment : undefined) ??
      null);

type FieldOf = (key: string) => QueryField | undefined;

function sliceRefusal(spec: InsightSpec, m: MeasureDefinition, fieldOf: FieldOf) {
  const key = sliceOf(spec);
  const slice = key === null ? undefined : fieldOf(key);
  if (key !== null && (!slice || !sliceable(slice, "slice")))
    return {
      path: "slice" as const,
      message: `${m.name} cannot be sliced by ${slice?.name ?? key}.`,
    };
  if (spec.bucket && !(slice && isDateField(slice)))
    return {
      path: "bucket" as const,
      message: "Only a date slice is counted by day, week, month, quarter, or year.",
    };
  return null;
}

function segmentRefusal(spec: InsightSpec, m: MeasureDefinition, fieldOf: FieldOf) {
  const key = segmentOf(spec);
  if (key === null) return null;
  if (m.fixed)
    return {
      path: "segment" as const,
      message: `${m.name} is already split by ${fixedSegments[m.fixed].name.toLowerCase()}.`,
    };
  const segment = fieldOf(key);
  if (!segment || !sliceable(segment, "segment"))
    return {
      path: "segment" as const,
      message: `${m.name} cannot be split by ${segment?.name ?? key}.`,
    };
  if (key === sliceOf(spec))
    return { path: "segment" as const, message: "Choose a segment other than the slice." };
  return null;
}

/**
 * Why a spec cannot be read, with the fields of its subject (`fieldOf`, Attributes by key), or
 * null. A measure with a segment of its own takes no other; a date never segments; a slice never
 * repeats as its segment; a burn-up has its own dates.
 */
export function specRefusal(spec: InsightSpec, fieldOf: FieldOf): SpecRefusal | null {
  const m = measures[spec.measure];
  const stages = stagesRefusal(spec, m);
  if (stages) return stages;
  if (m.chart !== "burn_up")
    return sliceRefusal(spec, m, fieldOf) ?? segmentRefusal(spec, m, fieldOf);
  return (spec.slice && spec.slice !== NO_SLICE) || spec.segment
    ? { path: "slice", message: `${m.name} is drawn over time; it takes no slice or segment.` }
    : null;
}

/** What a measure of time in stage says with no stage chosen, as Linear's "Select at least one status". */
export const CHOOSE_A_STAGE = "Choose at least one stage.";

/** Stages are read only by a measure of time in stage, which needs at least one. */
function stagesRefusal(spec: InsightSpec, m: MeasureDefinition): SpecRefusal | null {
  if (m.stages && !spec.stages?.length) return { path: "stages", message: CHOOSE_A_STAGE };
  if (!m.stages && spec.stages?.length)
    return { path: "stages", message: `${m.name} is not read by stage.` };
  return null;
}

/** Values whose colours mean something, fixed in every chart (Linear's `dimensionsWithSemanticColors`). */
export const semanticValues = {
  timeliness: timelinessValues,
  evidence: evidenceStates,
  returned: fixedSegments.returned.values,
  draft_outcome: fixedSegments.draft_outcome.values,
} as const satisfies Partial<Record<string, readonly string[]>>;

/** The words of a segment's fixed or semantic value. */
export const fixedValueWords = (value: string) =>
  fixedSegmentWords[value] ?? evidenceWords[value as keyof typeof evidenceWords];
