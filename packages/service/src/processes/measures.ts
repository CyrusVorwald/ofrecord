import { isPending, isPerson } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import type * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { exactlyOne, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { returnedBy, type ScanEntry, type ScanVersion, time } from "./history-scan.ts";

/**
 * The baseline measures of a Process (docs/assisted-submission.md, Process health, Measures): how
 * long a person takes to decide each Requirement from when it opened, and over the judgements, a
 * person's Decisions on review and approval Requirements, how long they took, how many Cases were
 * returned, how many were made after their decider opened the Evidence they name, how many cite a
 * frozen page, and what became of the Drafts on its Cases, over a window.
 * From the history alone, with no model, pure after the reads.
 */
type Measures = z.output<typeof contracts.getProcessHealth.output>["totals"]["measures"];

export const hours = (ms: number) => Math.round(ms / 360_000) / 10;

/** The nearest rank on the ascending list: the value at ⌈p × n⌉, null for none. */
const percentile = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.ceil(p * sorted.length) - 1] as number) : null;

export const spread = (list: number[]) => {
  const sorted = [...list].sort((a, b) => a - b);
  return { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) };
};

const share = (part: number, whole: number) => (whole ? part / whole : null);

/** A span from when a Requirement opened to the next Decision a person recorded on it. */
export interface DecideSpan {
  requirementId: string;
  ms: number;
  /** The Decision that closed it. */
  entry: ScanEntry;
}

/** One Case: its entries by `as_of`, the version in force at the last, and its spans to decide. */
export interface CaseRun {
  entries: ScanEntry[];
  version: ScanVersion;
  spans: DecideSpan[];
}

/** What became of the Drafts on some Cases in a window, as `draft_counts` answers. */
export type DraftCounts = Measures["drafts"];

/** An instant window, `from` excluded and `to` included; the whole history has `from` -Infinity. */
export interface Window {
  from: number;
  to: number;
}

const within = (w: Window, at: Date | string) => time(at) > w.from && time(at) <= w.to;

const decisionOn = (e: ScanEntry, id: string) => e.requirement_id === id && e.effect !== null;

/** When the entry records `id` opened, else its own instant. */
const openedAt = (e: ScanEntry, id: string) =>
  time(e.detail.opened?.find((o) => o.requirement_id === id)?.at ?? e.occurred_at);

/**
 * `id`'s spans to decide on one Case. A span opens as one to satisfy does, when the Requirement
 * becomes open or awaiting reconfirmation with none open; a person's Decision on it closes the
 * span, whatever its effect, and opens the next at once when it leaves the Requirement pending; any
 * other Decision, or a move to satisfied or a status that drops it, ends the span uncounted. A time
 * blocked in between counts.
 */
function spansFor(entries: ScanEntry[], id: string): DecideSpan[] {
  const spans: DecideSpan[] = [];
  let start: number | null = null;
  for (const e of entries) {
    const after = e.requirement_statuses_after[id];
    if (decisionOn(e, id)) {
      if (start !== null && isPerson(e.actor_kind))
        spans.push({ requirementId: id, ms: time(e.occurred_at) - start, entry: e });
      start = null;
    } else if (after === undefined || after === e.requirement_statuses_before[id]) continue;
    if (after !== undefined && isPending(after)) start ??= openedAt(e, id);
    else if (after !== "blocked") start = null;
  }
  return spans;
}

/** Every Requirement's spans to decide on one Case. */
export function decideSpans(entries: ScanEntry[]): DecideSpan[] {
  const ids = new Set(entries.flatMap((e) => Object.keys(e.requirement_statuses_after)));
  return [...ids].flatMap((id) => spansFor(entries, id));
}

type RequirementKind = ProcessDefinition["requirements"][number]["kind"];

/** The kind of each Requirement in each version, to tell a judgement by the version in force at it. */
export type KindOf = (versionId: string, requirementId: string) => RequirementKind | undefined;

export const kindsOf =
  (versions: Map<string, ScanVersion>): KindOf =>
  (versionId, requirementId) =>
    versions.get(versionId)?.definition.requirements.find((r) => r.id === requirementId)?.kind;

/** A person's Decision on a review or an approval. */
const isJudgement = (e: ScanEntry, kindOf: KindOf) => {
  if (e.effect === null || e.requirement_id === null || !isPerson(e.actor_kind)) return false;
  const kind = kindOf(e.process_version_id, e.requirement_id);
  return kind === "review" || kind === "approval";
};

/**
 * The measures of `cases` over `w`, with `drafts`, what became of their Drafts in it. Hook for slice
 * A: once a reason cites by reference (`text_references` with `source_kind` `case_history`), the
 * scan adds whether each Decision's reason cites, and a count of those judgements joins these.
 */
export function measuresOf(
  cases: CaseRun[],
  drafts: DraftCounts,
  at: { kindOf: KindOf; window: Window },
): Measures {
  const { kindOf, window: w } = at;
  const judged = (e: ScanEntry) => within(w, e.occurred_at) && isJudgement(e, kindOf);
  const judgements = cases.flatMap((c) => c.entries.filter(judged));
  const spans = cases.flatMap((c) => c.spans.filter((s) => judged(s.entry)));
  const casesJudged = cases.filter((c) => c.entries.some(judged));
  const returned = casesJudged.filter((c) =>
    c.entries.some((e) => within(w, e.occurred_at) && returnedBy(e, null)),
  ).length;
  const naming = judgements.filter((e) => e.names_document).length;
  const opened = judgements.filter((e) => e.opened_evidence).length;
  return {
    judgements: judgements.length,
    hours_to_decide: spread(spans.map((s) => hours(s.ms))),
    cases_judged: casesJudged.length,
    cases_returned: returned,
    returned_share: share(returned, casesJudged.length),
    naming_evidence: naming,
    opened_evidence: opened,
    opened_evidence_share: share(opened, naming),
    citing_page: judgements.filter((e) => e.cites_page).length,
    drafts,
  };
}

/**
 * What became of the Drafts on `caseIds` resolved in `w`. A Draft is its owner's alone, so the
 * count is the definer-rights function `draft_counts`, which reads only the resolved Drafts on the
 * Cases the caller reads and answers counts, never rows (ADR 0013, section 4).
 */
export function draftCounts(tx: Tx, caseIds: string[], w: Window): Promise<DraftCounts> {
  const instant = (ms: number) =>
    Number.isFinite(ms) ? new Date(ms).toISOString() : ms > 0 ? "infinity" : "-infinity";
  return exactlyOne<DraftCounts>(
    tx,
    sql`SELECT * FROM draft_counts(${uuidArray(caseIds)}, ${instant(w.from)}::timestamptz, ${instant(w.to)}::timestamptz)`,
    "draft counts",
  );
}
