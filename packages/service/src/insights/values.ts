import {
  type CaseRun,
  type DraftFate,
  hours,
  type InsightItem,
  judgedIn,
  type KindOf,
  returnedIn,
  type ScanVersion,
  satisfySpans,
  stageTime,
  time,
  type Window,
} from "@ofrecord/engine";
import type { InsightMeasure } from "@ofrecord/schemas/insights";
import type { InsightRow } from "./rows.ts";

/**
 * Each row's value for a measure, from slice M's definitions alone (docs/assisted-submission.md,
 * Process health, Measures): which Decisions are judgements, the span each closes, when an open
 * Requirement last opened, which Cases a person's Return sent back, and what became of each Draft.
 * The rows were chosen by the case query; nothing here chooses a row by a filter of its own.
 */

/** What the measures read of the history: each Case's run, the kinds by version, the window, the Drafts. */
export interface Measured {
  runs: Map<string, CaseRun>;
  kindOf: KindOf;
  /** Every version of the Process, which time in stage reads each entry's stages from. */
  versions: Map<string, ScanVersion>;
  /** The stages time in stage reads. */
  stages: readonly string[];
  window: Window;
  at: Date;
  fates: DraftFate[];
}

/** An item of the reading, with the row it came from and when it is dated. */
export interface Valued extends InsightItem {
  row: InsightRow;
  at: Date;
}

const keys = (row: InsightRow) => (row.slice.length ? row.slice.map((k) => k ?? "") : [""]);

const item = (row: InsightRow, value: number | null, segment = row.segment, at = row.dated) => ({
  id: row.id,
  groups: keys(row),
  segment,
  value,
  row,
  at,
});

/** The judgements in the window, by their history entry. */
function judgements(m: Measured) {
  const judged = judgedIn(m.kindOf, m.window);
  return new Set(
    [...m.runs.values()].flatMap((r) => r.entries.filter(judged).map((e) => e.history_id)),
  );
}

/** The hours of each span a judgement closed, by the entry that closed it. */
function decideHours(m: Measured) {
  const judged = judgedIn(m.kindOf, m.window);
  return new Map(
    [...m.runs.values()].flatMap((r) =>
      r.spans.filter((s) => judged(s.entry)).map((s) => [s.entry.history_id, hours(s.ms)] as const),
    ),
  );
}

/** How long each open Requirement has been open at the instant, by M's span to satisfy. */
function openHours(row: InsightRow, m: Measured): number | null {
  const run = m.runs.get(row.case_id);
  if (!run || row.requirement_id === null) return null;
  const { open } = satisfySpans(run.entries, row.requirement_id);
  return open === null ? null : hours(m.at.getTime() - open);
}

/**
 * Each Case's hours in the stages chosen, dated by when it last left them, or the instant while it
 * is still in one; a Case never in them, or one that left them before the window, has none.
 */
function stageItems(rows: InsightRow[], m: Measured): Valued[] {
  return rows.flatMap((r) => {
    const run = m.runs.get(r.case_id);
    const spent = run && stageTime(run.entries, m.versions, m.stages, m.at);
    if (!spent) return [];
    const at = spent.left === null ? m.at : new Date(spent.left);
    if (time(at) <= m.window.from) return [];
    return [item(r, hours(spent.ms), r.segment, at)];
  });
}

/** A Case's Drafts as items, each in its Case's groups, split by what became of it. */
function draftItems(rows: InsightRow[], m: Measured): Valued[] {
  const byCase = new Map(rows.map((r) => [r.case_id, r]));
  return m.fates
    .filter((f) => time(f.resolved_at) > m.window.from && time(f.resolved_at) <= m.window.to)
    .flatMap((f) => {
      const row = byCase.get(f.case_id);
      return row
        ? [{ ...item(row, null, f.outcome, new Date(f.resolved_at)), id: f.draft_id }]
        : [];
    });
}

/** The items a measure reads from its rows. */
export function itemsOf(measure: InsightMeasure, rows: InsightRow[], m: Measured): Valued[] {
  switch (measure) {
    case "decisions":
    case "evidence_opened": {
      const judged = judgements(m);
      return rows
        .filter((r) => r.history_id !== null && judged.has(r.history_id))
        .map((r) => item(r, null));
    }
    case "time_to_decide": {
      const spans = decideHours(m);
      return rows.flatMap((r) => {
        const h = r.history_id === null ? undefined : spans.get(r.history_id);
        return h === undefined ? [] : [item(r, h)];
      });
    }
    case "time_open":
      return rows.flatMap((r) => {
        const h = openHours(r, m);
        return h === null ? [] : [item(r, h, r.segment, m.at)];
      });
    case "time_in_stage":
      return stageItems(rows, m);
    case "returns":
      return returnItems(rows, m);
    case "draft_outcomes":
      return draftItems(rows, m);
    case "sampled_disagreed":
      return [];
    default:
      return rows.map((r) => item(r, null));
  }
}

/** The Cases with a judgement in the window, each split by whether a person's Return sent it back. */
function returnItems(rows: InsightRow[], m: Measured): Valued[] {
  const judged = judgedIn(m.kindOf, m.window);
  return rows.flatMap((r) => {
    const run = m.runs.get(r.case_id);
    if (!run?.entries.some(judged)) return [];
    return [item(r, null, returnedIn(run, m.window) ? "returned" : "not_returned")];
  });
}

/** Whether a measure reads the history scan, slice M's, beside its rows. */
export const readsHistory = (measure: InsightMeasure) =>
  [
    "decisions",
    "evidence_opened",
    "time_to_decide",
    "time_open",
    "time_in_stage",
    "returns",
  ].includes(measure);
