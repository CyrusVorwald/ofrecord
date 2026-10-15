import { isPending, isPerson } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import type * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { rows, type Tx } from "../session/index.ts";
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

/** What became of a Draft on a Case, and when it was drafted and resolved, by the database's clock. */
export interface DraftFate {
  case_id: string;
  outcome: "sent_as_is" | "sent_edited" | "discarded";
  drafted_at: Date;
  resolved_at: Date;
}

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
 * The measures of `cases` over `w`, with what became of their Drafts in it. Hook for slice
 * A: once a reason cites by reference (`text_references` with `source_kind` `case_history`), the
 * scan adds whether each Decision's reason cites, and a count of those judgements joins these.
 */
export function measuresOf(
  cases: CaseRun[],
  fates: DraftFate[],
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
    drafts: draftsIn(fates, w),
  };
}

/** What became of the Drafts resolved in `w`, and the hours from drafted to resolved. */
function draftsIn(fates: DraftFate[], w: Window) {
  const resolved = fates.filter((f) => within(w, f.resolved_at));
  const count = (outcome: DraftFate["outcome"]) =>
    resolved.filter((f) => f.outcome === outcome).length;
  return {
    sent_as_is: count("sent_as_is"),
    edited: count("sent_edited"),
    discarded: count("discarded"),
    hours_to_resolve: spread(resolved.map((f) => hours(time(f.resolved_at) - time(f.drafted_at)))),
  };
}

/**
 * What became of the Drafts on `caseIds` resolved by `asOf`, from `draft_outcomes`, which holds no
 * text and is read as its Case is (ADR 0013, section 4), so every reader of the Case counts them.
 */
export function draftFates(tx: Tx, caseIds: string[], asOf: Date): Promise<DraftFate[]> {
  if (!caseIds.length) return Promise.resolve([]);
  return rows<DraftFate>(
    tx,
    sql`SELECT case_id, outcome, drafted_at, resolved_at FROM draft_outcomes
         WHERE case_id = ANY(${uuidArray(caseIds)}) AND resolved_at <= ${asOf}`,
  );
}
