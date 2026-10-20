import {
  canonical,
  endOf,
  isPerson,
  returnedBy,
  type Scan,
  type ScanEntry,
  type ScanVersion,
  time,
} from "@ofrecord/engine";
import type { Check, CheckRunResult, CheckRunView } from "@ofrecord/schemas";
import {
  type CheckTally,
  type SubmissionOutcome,
  submissionOutcomes,
} from "@ofrecord/schemas/contracts/checks";
import { asksFor } from "../processes/history-scan.ts";

/** A run as scoring reads it. */
export interface ScoredRun {
  id: string;
  check_id: string;
  check_snapshot: Check;
  process_version_id: string;
  version_number: number;
  attached_to: CheckRunView["attached_to"];
  result: CheckRunResult;
  setting_in_force: Check["setting"];
  sampled: boolean;
  adapter: string;
  model_name: string | null;
  model_version: string | null;
  case_id: string;
  requirement_id: string | null;
  created_at: Date;
  /** The sample still hides its result by `as_of`. */
  hidden: boolean;
}

type Score = "hit" | "miss" | "false_alarm" | "not_scored";

export interface Pair {
  run: ScoredRun;
  /** The submission's entry and its outcome; null for a pair the sample scored. */
  submission: ScanEntry | null;
  outcome: SubmissionOutcome | null;
  score: Score;
}

/** A submission: its entry and the Requirement it submits, null for a `start-case`. */
interface Submission {
  entry: ScanEntry;
  requirementId: string | null;
}

/** A Check's track: a change to any of these starts its record again. */
export const trackOf = (check: Check) =>
  canonical({ question: check.question, answer: check.answer, reads: check.reads });

const kindIn = (version: ScanVersion | undefined, requirementId: string | null) =>
  version?.definition.requirements.find((r) => r.id === requirementId)?.kind;

/**
 * A `start-case`, a satisfying Decision on a submission Requirement, or a Decision by a Check; a
 * reconfirmation rests on no runs, so it is none.
 */
function submissionsOf(entries: ScanEntry[], versions: Scan["versions"]): Submission[] {
  return entries.flatMap((e): Submission[] => {
    if (e.command === "start_case") return [{ entry: e, requirementId: null }];
    const submits =
      e.effect === "satisfies" &&
      e.command !== "reconfirm" &&
      (e.authority === "check" ||
        kindIn(versions.get(e.process_version_id), e.requirement_id) === "submission");
    return submits ? [{ entry: e, requirementId: e.requirement_id }] : [];
  });
}

/** A submission's window: its own entry and those after it, before the next submission on its Requirement. */
function windowOf(entries: ScanEntry[], subs: Submission[], s: Submission) {
  const { sequence } = s.entry;
  const next =
    s.requirementId === null
      ? undefined
      : subs.find((t) => t.requirementId === s.requirementId && t.entry.sequence > sequence);
  return entries.filter(
    (e) => e.sequence >= sequence && (next === undefined || e.sequence < next.entry.sequence),
  );
}

/** A Return's outcome for `run`, by the asks that belong to the submission's Requirement. */
function askedFor(ret: ScanEntry, s: Submission, run: ScoredRun, versions: Scan["versions"]) {
  if (!ret.asks?.length) return "returned_without_asks";
  const asks = s.requirementId === null ? ret.asks : asksFor(ret, s.requirementId, versions);
  return asks.some((a) => "check" in a.about && a.about.check === run.check_id)
    ? "returned_for_check"
    : "returned_for_other_reason";
}

/** Whether `e` reached a Milestone that requires `requirementId`, in the version in force at `e`. */
const reaches = (e: ScanEntry, requirementId: string, versions: Scan["versions"]) =>
  e.milestones_after.some(
    (m) =>
      !e.milestones_before.includes(m) &&
      versions
        .get(e.process_version_id)
        ?.definition.milestones.find((x) => x.id === m)
        ?.requires.includes(requirementId),
  );

/**
 * Accepted, rejected, or open, from a submission's window that no Return answered; the end is the
 * one in force by the engine's rule, so a Case reopened since reads by what came after.
 */
function settled(window: ScanEntry[], s: Submission, versions: Scan["versions"]) {
  const end = endOf(window.flatMap((e) => e.detail.changes))?.state;
  const { requirementId } = s;
  if (
    end === "approved" ||
    end === "closed" ||
    (requirementId !== null && window.some((e) => reaches(e, requirementId, versions)))
  )
    return "accepted";
  return end === "rejected" ? "rejected" : "open";
}

function outcomeOf(
  window: ScanEntry[],
  s: Submission,
  run: ScoredRun,
  versions: Scan["versions"],
): SubmissionOutcome {
  const ret = window.find((e) => returnedBy(e, s.requirementId));
  return ret ? askedFor(ret, s, run, versions) : settled(window, s, versions);
}

/** The score of a run at a submission with its outcome, by the table. */
function scoreOf(run: ScoredRun, entry: ScanEntry, outcome: SubmissionOutcome): Score {
  if (run.hidden) return "not_scored";
  if (run.result === "clear")
    return outcome === "accepted"
      ? "hit"
      : outcome === "returned_for_check"
        ? "miss"
        : "not_scored";
  const past =
    run.setting_in_force === "advise" ||
    entry.check_overrides.some((o) => o.check_run_id === run.id);
  if (run.result !== "concern" || !past) return "not_scored";
  return outcome === "returned_for_check"
    ? "hit"
    : outcome === "accepted"
      ? "false_alarm"
      : "not_scored";
}

/** A clear sampled run of a `decide` Check on an acknowledgement, which the sample scores. */
const inSample = (run: ScoredRun, versions: Scan["versions"]) =>
  run.sampled &&
  !run.hidden &&
  run.result === "clear" &&
  run.setting_in_force === "decide" &&
  run.attached_to === "requirement" &&
  kindIn(versions.get(run.process_version_id), run.requirement_id) === "acknowledgement";

/** The score the first Decision on the run's Requirement after it gives the run: a person's alone counts. */
function sampleScore(decision: ScanEntry, checkId: string): Score {
  if (!isPerson(decision.actor_kind)) return "not_scored";
  if (decision.effect === "satisfies") return "hit";
  if (decision.effect !== "returns") return "not_scored";
  const asks = decision.asks ?? [];
  const named = asks.some((a) => "check" in a.about && a.about.check === checkId);
  return named || asks.length === 0 ? "miss" : "not_scored";
}

/**
 * The sample's pairs on one Case: each run with the first Decision by anyone on its Requirement
 * after it, unless a later run of its Check there came first.
 */
function samplePairs(entries: ScanEntry[], runs: ScoredRun[], versions: Scan["versions"]): Pair[] {
  return runs
    .filter((r) => inSample(r, versions))
    .flatMap((run) => {
      const decision = entries.find(
        (e) =>
          e.effect !== null &&
          e.requirement_id === run.requirement_id &&
          time(e.occurred_at) >= time(run.created_at),
      );
      const replaced = runs.some(
        (r) =>
          r.check_id === run.check_id &&
          r.requirement_id === run.requirement_id &&
          r.id > run.id &&
          (!decision || time(r.created_at) <= time(decision.occurred_at)),
      );
      if (!decision || replaced) return [];
      return [{ run, submission: null, outcome: null, score: sampleScore(decision, run.check_id) }];
    });
}

/**
 * Scoring against what people decided (docs/assisted-submission.md, Scoring), pure over a scan of
 * the history and the runs: every pair the runs give, each submission with each of its runs, the
 * outcome read from the submission's window, then the sample of an acknowledgement.
 */
export function scoreRuns(scan: Scan, runs: ScoredRun[]): Pair[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const runsOf = Map.groupBy(runs, (r) => r.case_id);
  return [...Map.groupBy(scan.entries, (e) => e.case_id)].flatMap(([caseId, entries]) => {
    const subs = submissionsOf(entries, scan.versions);
    const submitted = subs.flatMap((s) => {
      const window = windowOf(entries, subs, s);
      return [...new Set(s.entry.check_run_ids)].flatMap((id) => {
        const run = byId.get(id);
        if (!run) return [];
        const outcome = outcomeOf(window, s, run, scan.versions);
        return [{ run, submission: s.entry, outcome, score: scoreOf(run, s.entry, outcome) }];
      });
    });
    return [...submitted, ...samplePairs(entries, runsOf.get(caseId) ?? [], scan.versions)];
  });
}

/** Hits, misses, false alarms, and what they add to: the figures an author reads. */
export function figuresOf(pairs: Pair[]) {
  const n = (score: Score) => pairs.filter((p) => p.score === score).length;
  const hits = n("hit");
  const misses = n("miss");
  const false_alarms = n("false_alarm");
  return { hits, misses, false_alarms, scored: hits + misses + false_alarms };
}

export type Figures = ReturnType<typeof figuresOf>;

const rate = (over: number, under: number) => (under === 0 ? null : over / under);

/** The figures of `runs` and the `pairs` they gave, as `get-check-accuracy` answers them. */
export function tally(runs: ScoredRun[], pairs: Pair[]): CheckTally {
  const { hits, misses, false_alarms, scored } = figuresOf(pairs);
  const clear_hits = pairs.filter((p) => p.score === "hit" && p.run.result === "clear").length;
  const ofResult = (result: CheckRunResult | "hidden") =>
    runs.filter((r) => (r.hidden ? "hidden" : r.result) === result).length;
  return {
    runs: {
      clear: ofResult("clear"),
      concern: ofResult("concern"),
      unsure: ofResult("unsure"),
      unavailable: ofResult("unavailable"),
      hidden: ofResult("hidden"),
    },
    submissions: Object.fromEntries(
      submissionOutcomes.map((o) => [
        o,
        new Set(pairs.filter((p) => p.outcome === o).map((p) => p.submission)).size,
      ]),
    ) as CheckTally["submissions"],
    hits,
    misses,
    false_alarms,
    not_scored: pairs.length - scored,
    clear_hits,
    from_sample: pairs.filter((p) => p.outcome === null && p.score !== "not_scored").length,
    accuracy: rate(hits, scored),
    agreement_when_clear: rate(clear_hits, clear_hits + misses),
  };
}
