import type {
  ActorKind,
  Authority,
  HistoryCommand,
  HistoryDetail,
  OutcomeEffect,
  OutputOf,
  ProcessDefinition,
  RequirementKind,
  RequirementStatus,
  StoredCheckOverride,
  StoredReturnAsk,
} from "@ofrecord/schemas";
import type { getProcessHealth } from "@ofrecord/schemas/contracts/processes";
import { isJudgement } from "@ofrecord/schemas/lists";
import { isPerson } from "./evaluate/actions.ts";
import { percentile } from "./insights.ts";
import { isDropped, isPending } from "./status.ts";

/**
 * A Process's history as the service reads it once (`scanProcess`, in the service), each entry with
 * what the measures read: pure from here on, so the measures are defined once and tested alone.
 */
export interface ScanEntry {
  /** The history entry's id; a Decision names it as `history_id`. */
  history_id: string;
  case_id: string;
  sequence: number;
  occurred_at: Date;
  command: HistoryCommand;
  process_version_id: string;
  requirement_id: string | null;
  actor_kind: ActorKind;
  authority: Authority;
  check_run_ids: string[];
  check_overrides: StoredCheckOverride[];
  milestones_before: string[];
  milestones_after: string[];
  requirement_statuses_before: Record<string, RequirementStatus>;
  requirement_statuses_after: Record<string, RequirementStatus>;
  detail: HistoryDetail;
  /** The entry's Decision, when it records one. */
  effect: OutcomeEffect | null;
  asks: StoredReturnAsk[] | null;
  /**
   * Whether the entry's Decision names a document's Version as Evidence, whether its decider opened
   * one of those before deciding (case_opens, wave 4), and whether one is a frozen page; false with none.
   */
  names_document: boolean;
  opened_evidence: boolean;
  cites_page: boolean;
}

export interface ScanVersion {
  id: string;
  version_number: number;
  definition: ProcessDefinition;
}

export interface Scan {
  /** By Case, then sequence. */
  entries: ScanEntry[];
  /** Every version of the Process, by number. */
  versions: Map<string, ScanVersion>;
}

export const time = (at: Date | string) => new Date(at).getTime();

/** Whether a person's Return in `e` reopened `requirementId`, or with null any Requirement. */
export const returnedBy = (e: ScanEntry, requirementId: string | null) =>
  isPerson(e.actor_kind) &&
  e.detail.changes.some(
    (c) => c.kind === "returned" && (requirementId === null || c.requirementId === requirementId),
  );

type Measures = OutputOf<typeof getProcessHealth>["totals"]["measures"];

export const hours = (ms: number) => Math.round(ms / 360_000) / 10;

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
  draft_id: string;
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

/**
 * A Requirement's spans on a Case, each from when it became open or awaiting reconfirmation with no
 * span open to when it became satisfied, and when the one still open last opened.
 */
export function satisfySpans(entries: ScanEntry[], id: string) {
  const closed: number[] = [];
  let start: number | null = null;
  let opened: number | null = null;
  for (const e of entries) {
    const before = e.requirement_statuses_before[id];
    const after = e.requirement_statuses_after[id];
    if (after === undefined || after === before) continue;
    if (isPending(after)) {
      opened = openedAt(e, id);
      start ??= opened;
    } else if (after === "satisfied" && start !== null) {
      closed.push(time(e.occurred_at) - start);
      start = null;
    } else if (isDropped(after)) start = null;
  }
  const now = entries.at(-1)?.requirement_statuses_after[id];
  const open = now !== undefined && isPending(now) ? opened : null;
  return { closed, open };
}

/** Whether a Case ended in `e`, or, reopened in it, no longer has (docs/case-model.md, Case lifecycle). */
const endsIn = (e: ScanEntry, ended: boolean) =>
  e.detail.changes.reduce(
    (now, c) => (c.kind === "ended" ? true : c.kind === "case_reopened" ? false : now),
    ended,
  );

/**
 * Whether any stage of `ids` is active after `e`: the version in force there defines it, and it is
 * active from its entry Milestone (from the start when it names none) until its completing one, so
 * a Return that loses a Milestone puts the Case back in the stage (glossary, Stage).
 */
function inStages(e: ScanEntry, versions: Map<string, ScanVersion>, ids: readonly string[]) {
  const reached = new Set(e.milestones_after);
  return (versions.get(e.process_version_id)?.definition.stages ?? []).some(
    (st) =>
      ids.includes(st.id) &&
      (st.entersWhen === undefined || reached.has(st.entersWhen)) &&
      !reached.has(st.completesAt),
  );
}

/**
 * How long one Case spent in any of the stages `ids` up to `at`, from its history (wave 7, CMP-9; as
 * Linear's Time in status sums an issue's time in the statuses chosen): each span from the entry
 * that puts it in one of them to the entry that takes it out of all of them, or ends the Case, and a
 * span still open counted to `at`; time in two of them at once counts once. With when it last left
 * them, or null while it is still in one; null when it was never in any.
 */
export function stageTime(
  entries: ScanEntry[],
  versions: Map<string, ScanVersion>,
  ids: readonly string[],
  at: Date,
): { ms: number; left: number | null } | null {
  let ms = 0;
  let start: number | null = null;
  let left: number | null = null;
  let entered = false;
  let ended = false;
  for (const e of entries) {
    ended = endsIn(e, ended);
    const active = !ended && inStages(e, versions, ids);
    const t = time(e.occurred_at);
    if (active && start === null) {
      start = t;
      entered = true;
    } else if (!active && start !== null) {
      ms += t - start;
      left = t;
      start = null;
    }
  }
  if (!entered) return null;
  if (start === null) return { ms, left };
  return { ms: ms + Math.max(0, at.getTime() - start), left: null };
}

/** Every Requirement's spans to decide on one Case. */
export function decideSpans(entries: ScanEntry[]): DecideSpan[] {
  const ids = new Set(entries.flatMap((e) => Object.keys(e.requirement_statuses_after)));
  return [...ids].flatMap((id) => spansFor(entries, id));
}

/** Each Case of a scan, by Case, with the version in force at its last entry and its spans to decide. */
export const runsOf = (scan: Scan): CaseRun[] =>
  [...Map.groupBy(scan.entries, (e) => e.case_id).values()].map((entries) => ({
    entries,
    version: scan.versions.get(entries.at(-1)?.process_version_id ?? "") as ScanVersion,
    spans: decideSpans(entries),
  }));

/** The kind of each Requirement in each version, to tell a judgement by the version in force at it. */
export type KindOf = (versionId: string, requirementId: string) => RequirementKind | undefined;

export const kindsOf =
  (versions: Map<string, ScanVersion>): KindOf =>
  (versionId, requirementId) =>
    versions.get(versionId)?.definition.requirements.find((r) => r.id === requirementId)?.kind;

/** A person's Decision on a review or an approval. */
const judgedByPerson = (e: ScanEntry, kindOf: KindOf) => {
  if (e.effect === null || e.requirement_id === null || !isPerson(e.actor_kind)) return false;
  const kind = kindOf(e.process_version_id, e.requirement_id);
  return kind !== undefined && isJudgement(kind);
};

/** Whether an entry is a judgement made in `w`: what each judgement measure counts, here and in Insights. */
export const judgedIn = (kindOf: KindOf, w: Window) => (e: ScanEntry) =>
  within(w, e.occurred_at) && judgedByPerson(e, kindOf);

/** Whether a person's Return in `w` sent the Case back. */
export const returnedIn = (c: CaseRun, w: Window) =>
  c.entries.some((e) => within(w, e.occurred_at) && returnedBy(e, null));

/**
 * The baseline measures of a Process (docs/assisted-submission.md, Process health, Measures) over
 * `w`: how long a person takes to decide each Requirement from when it opened, and over the
 * judgements, a person's Decisions on review and approval Requirements, how long they took, how
 * many Cases were returned, how many were made after their decider opened the Evidence they name,
 * how many cite a frozen page, and what became of the Drafts on its Cases. From the history alone,
 * with no model, pure after the reads.
 */
export function measuresOf(
  cases: CaseRun[],
  fates: DraftFate[],
  at: { kindOf: KindOf; window: Window },
): Measures {
  return measuresFrom(measureTally(cases, fates, at));
}

/**
 * What the measures are made of, counts and the hours behind each spread, so a reader that reads a
 * Process's Cases in pages adds each page's tally and computes the measures once (quality service
 * H-13); `measuresOf` is one page's.
 */
export interface MeasureTally {
  judgements: number;
  decide: number[];
  casesJudged: number;
  returned: number;
  naming: number;
  opened: number;
  citingPage: number;
  drafts: { sent_as_is: number; edited: number; discarded: number; resolve: number[] };
}

/** One page's tally of the measures over `w`. */
export function measureTally(
  cases: CaseRun[],
  fates: DraftFate[],
  at: { kindOf: KindOf; window: Window },
): MeasureTally {
  const { kindOf, window: w } = at;
  const judged = judgedIn(kindOf, w);
  const judgements = cases.flatMap((c) => c.entries.filter(judged));
  const spans = cases.flatMap((c) => c.spans.filter((s) => judged(s.entry)));
  const casesJudged = cases.filter((c) => c.entries.some(judged));
  const resolved = fates.filter((f) => within(w, f.resolved_at));
  const count = (outcome: DraftFate["outcome"]) =>
    resolved.filter((f) => f.outcome === outcome).length;
  return {
    judgements: judgements.length,
    decide: spans.map((s) => hours(s.ms)),
    casesJudged: casesJudged.length,
    returned: casesJudged.filter((c) => returnedIn(c, w)).length,
    naming: judgements.filter((e) => e.names_document).length,
    opened: judgements.filter((e) => e.opened_evidence).length,
    citingPage: judgements.filter((e) => e.cites_page).length,
    drafts: {
      sent_as_is: count("sent_as_is"),
      edited: count("sent_edited"),
      discarded: count("discarded"),
      resolve: resolved.map((f) => hours(time(f.resolved_at) - time(f.drafted_at))),
    },
  };
}

/** Two tallies as one, as if their Cases were read together. */
export const addMeasures = (a: MeasureTally, b: MeasureTally): MeasureTally => ({
  judgements: a.judgements + b.judgements,
  decide: [...a.decide, ...b.decide],
  casesJudged: a.casesJudged + b.casesJudged,
  returned: a.returned + b.returned,
  naming: a.naming + b.naming,
  opened: a.opened + b.opened,
  citingPage: a.citingPage + b.citingPage,
  drafts: {
    sent_as_is: a.drafts.sent_as_is + b.drafts.sent_as_is,
    edited: a.drafts.edited + b.drafts.edited,
    discarded: a.drafts.discarded + b.drafts.discarded,
    resolve: [...a.drafts.resolve, ...b.drafts.resolve],
  },
});

/** The measures a tally makes. */
export const measuresFrom = (t: MeasureTally): Measures => ({
  judgements: t.judgements,
  hours_to_decide: spread(t.decide),
  cases_judged: t.casesJudged,
  cases_returned: t.returned,
  returned_share: share(t.returned, t.casesJudged),
  naming_evidence: t.naming,
  opened_evidence: t.opened,
  opened_evidence_share: share(t.opened, t.naming),
  citing_page: t.citingPage,
  drafts: {
    sent_as_is: t.drafts.sent_as_is,
    edited: t.drafts.edited,
    discarded: t.drafts.discarded,
    hours_to_resolve: spread(t.drafts.resolve),
  },
});
