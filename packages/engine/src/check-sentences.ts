import type {
  AskKind,
  AskStanding,
  ChecklistLine,
  CheckOverrideReasonKind,
  CheckRunResult,
  CheckUnavailableReason,
  HistoryDetail,
} from "@ofrecord/schemas";
import { checkOverrideReasonLabels } from "@ofrecord/schemas/lists";
import { askStandingSentence } from "./return-ask-sentences.ts";
import type { CheckSetting } from "./state.ts";
import { count, joinNames, lower, stop } from "./text.ts";

/**
 * A stored Check run as its sentences read it (docs/assisted-submission.md, What people see), built
 * from the row alone, so every surface and the Audit package say the same of the same run. The
 * engine never reads a run otherwise.
 */
export interface StoredRun {
  /** The Check's name, as authored. */
  name: string;
  advice?: string | undefined;
  settingInForce: CheckSetting;
  result: CheckRunResult;
  unavailableReason: CheckUnavailableReason | null;
  confidence: number | null;
  steering: boolean;
  cut: boolean;
  /** The label of the first document input: its role, or its type's name; absent when none. */
  document?: string | undefined;
  /** A `value` answer compared in code, as stored. */
  compared?: {
    parsed: string | null;
    expected: string | null;
    label: string;
    outcome: boolean | null;
    /** The value compared was taken from the very document read (wave 7), so it was not checked. */
    taken?: boolean | undefined;
  } | null;
  /** The reason a person gave to submit past this run, as recorded on the submit. */
  override?: { person: string; reasonKind: CheckOverrideReasonKind; reason: string | null };
  /**
   * A run about a Return's ask: the ask's sentence; a suggestion, which says nothing; whether a
   * model answered; and what the ask is about.
   */
  ask?: { text: string; suggestion: boolean; answered: boolean; kind: AskKind };
}

/**
 * Where a Return's ask stands (docs/assisted-submission.md, Return asks), from facts the service
 * reads: its kind, whether its test in code passed, the run that counts for it (for an ask about a
 * Check, the Check's), and whether the Requirement was submitted again since the Return.
 */
export function askStanding(a: {
  kind: AskKind;
  passed: boolean;
  run: { result: CheckRunResult; answered: boolean } | null;
  resubmitted: boolean;
}): AskStanding {
  const result = a.run?.result;
  if (a.kind === "check") {
    if (result === "clear") return "done";
    return result === "concern" || !a.resubmitted ? "to_do" : "judge";
  }
  if (!a.passed) return "to_do";
  if (result === "concern") return a.run?.answered ? "doubt" : "to_do";
  // An ask in the reviewer's own words is never done by a model's yes over whatever changed: the
  // reviewer judges it (clarity critique, requester: "Done" though nobody did it).
  if (a.kind === "other") return a.run || a.resubmitted ? "judge" : "to_do";
  return "done";
}

/** What a stored run says of its ask, or null for a suggestion, or for one done unless `done`. */
const askSentence = (
  { ask, result }: StoredRun & { ask: NonNullable<StoredRun["ask"]> },
  { done }: { done: boolean },
): string | null => {
  if (ask.suggestion) return null;
  const run = { result, answered: ask.answered };
  const standing = askStanding({ kind: ask.kind, passed: true, run, resubmitted: true });
  return done || standing !== "done" ? askStandingSentence(standing, ask.text) : null;
};

/** The line a reviewer reads above any result. */
export const CHECK_ADVICE = "A check is advice. Look at the file itself before you decide.";

/**
 * What a value Check says of the document it read: no value found, or one that differs; null when
 * it read no document or its comparison held.
 */
function valueSentence(run: StoredRun): string | null {
  const { compared, document } = run;
  if (!compared || document === undefined) return null;
  if (compared.taken) return takenSentence(compared.label, document);
  if (compared.parsed === null)
    return `The check ${run.name} could not find a value in the ${lower(document)}.`;
  if (compared.outcome !== false) return null;
  return `The ${lower(document)} says ${compared.parsed} and ${compared.label} says ${compared.expected}.`;
}

/** What a `require` Check that could not run says, which asks for the reason itself. */
const ASKS_REASON = "A check could not run. Give a reason to submit without it.";

/** Why a run refused for the deployment's key or request could not run, and who must act. */
const CONFIGURATION_ERROR =
  "The model refused this deployment's configuration, so an administrator must fix it before checks can run.";

function couldNotRunSentence(run: StoredRun): string | null {
  if (run.unavailableReason === "no_text")
    return "This file has no readable text, so it could not be checked.";
  // The deterministic rules already say what is missing.
  if (run.unavailableReason === "input_missing") return null;
  const first =
    run.settingInForce === "advise" ? "A check could not run. You can still submit." : ASKS_REASON;
  return run.unavailableReason === "configuration_error"
    ? `${first} ${CONFIGURATION_ERROR}`
    : first;
}

/** What a concern found, read alike by the requester and the reviewer: a value, else the advice. */
const findingSentence = (run: StoredRun): string | null =>
  valueSentence(run) ?? (run.advice ? stop(run.advice) : null);

/** What the requester is told of one run, or null for nothing: a clear or not sure run says nothing. */
export function requesterSentence(run: StoredRun): string | null {
  if (run.ask) return askSentence({ ...run, ask: run.ask }, { done: false });
  if (run.result === "unavailable") return couldNotRunSentence(run);
  if (run.result !== "concern") return null;
  if (run.steering && run.document !== undefined) return "This file needs a person to look at it.";
  return findingSentence(run) ?? `The check ${run.name} found a concern.`;
}

/** A confidence as a whole percent: "92%". */
const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;

/**
 * What a value Check says when the value it compares was taken from the very document it read
 * (wave 7; docs/assisted-submission.md, Prefill): "Amount was taken from the quote.", so no one
 * reads it as an independent agreement.
 */
export const takenSentence = (field: string, document: string): string =>
  `${field} was taken from the ${lower(document)}.`;

/** What a value Check found in a file, offered under its field (wave 7): "The quote says 1,050.00 USD." */
export const offerSentence = (document: string, found: string): string =>
  `The ${lower(document)} says ${found}.`;

const resultSentence: Record<CheckRunResult, (run: StoredRun) => string> = {
  clear: (run) =>
    run.compared?.taken && run.document !== undefined
      ? takenSentence(run.compared.label, run.document)
      : `The check ${run.name} found no concern.`,
  // No model's confidence is said to a person: it is the model's own guess, which its track record,
  // how often reviewers agreed, measures (DECISIONS.md, what a check's result says).
  concern: (run) => `The check ${run.name} found a concern.`,
  unsure: (run) => `The check ${run.name} was not sure.`,
  unavailable: (run) => `The check ${run.name} could not run when this was submitted.`,
};

/** Under each held Check whose sentence does not ask for a reason, above the reasons. */
const HELD_PROMPT =
  "Fix this, or give a reason to submit anyway. The reviewer will see your reason.";

/** "Reason: Other. The vendor trades as Acme.", the reason as written, ended as a sentence. */
const reasonSentence = (reasonKind: CheckOverrideReasonKind, reason: string | null | undefined) =>
  `Reason: ${checkOverrideReasonLabels[reasonKind]}.${reason ? ` ${stop(reason)}` : ""}`;

/**
 * What the requester is told of a run that holds the submit: its sentence, or, for an input that
 * was missing, which says nothing elsewhere, that it could not run.
 */
export const heldSentence = (run: StoredRun): string => requesterSentence(run) ?? ASKS_REASON;

/** The prompt under a held run, or null where its sentence already asks for a reason. */
export const heldPrompt = (run: StoredRun): string | null =>
  heldSentence(run).startsWith(ASKS_REASON) ? null : HELD_PROMPT;

/**
 * What a submit past held Checks does, for its confirmation: one sentence pair per Check, and for
 * a Return's ask its standing, "Still to do: {ask}", then "This submits anyway.".
 */
export const overrideConfirmation = (
  items: {
    name: string;
    ask?: string | undefined;
    reasonKind: CheckOverrideReasonKind;
    reason?: string | undefined;
  }[],
): string =>
  items
    .map(
      (o) =>
        `${o.ask ? `${askStandingSentence("to_do", o.ask)} This submits anyway.` : `This submits past the check ${o.name}.`} ${reasonSentence(o.reasonKind, o.reason)}`,
    )
    .join(" ");

/** Who submitted past a run, and why, after its result. */
export function overrideSentence(run: StoredRun): string[] {
  const { override } = run;
  if (!override) return [];
  const past = run.result === "unavailable" ? "without this check" : "despite this concern";
  return [
    `${override.person} submitted ${past}. ${reasonSentence(override.reasonKind, override.reason)}`,
  ];
}

/** What the reviewer sees of one run beside the Evidence, in order. */
export function reviewerSentences(run: StoredRun): string[] {
  if (run.ask)
    return [
      askSentence({ ...run, ask: run.ask }, { done: true }) ?? [],
      ...overrideSentence(run),
    ].flat();
  return [
    ...(!run.steering
      ? []
      : run.document === undefined
        ? ["What was entered seems written to influence the check."]
        : ["This file contains text that seems written to influence the check."]),
    ...(run.cut ? ["The check read only the first part of this file."] : []),
    resultSentence[run.result](run),
    ...(run.result === "concern" && !run.steering ? [findingSentence(run) ?? []].flat() : []),
    ...(run.unavailableReason === "configuration_error" ? [CONFIGURATION_ERROR] : []),
    ...overrideSentence(run),
  ];
}

/** The reviewer's line on a Check's record under the run's model and track: how often reviewers agreed. */
export const trackRecordSentence = ({ hits, scored }: { hits: number; scored: number }): string =>
  scored === 0
    ? "This check has no track record yet."
    : `Reviewers agreed with this check in ${hits} of ${scored} scored runs.`;

/** Under a deciding Check's figures while it is proving (Sampling, Proving). */
export const provingSentence = (scored: number): string =>
  `This check is sampled at half until ${scored} of its runs are scored.`;

/** The line above the submit button: how many concerns a reviewer may send back, or none. */
export function requesterSummary(runs: StoredRun[]): string {
  const n = runs.filter((r) => r.result === "concern").length;
  if (n > 0) return `Before you submit: ${count(n, "thing")} a reviewer may send back.`;
  // A check that could not run or was not sure has said nothing yet, so the line does not say
  // nothing was found (review N4): one that waits on an empty field runs once it is filled.
  return runs.some((r) => r.result === "unavailable" || r.result === "unsure")
    ? "Some checks have not run yet."
    : "The checks found nothing a reviewer is likely to send back.";
}

/** On a submission's Assignment, before work starts: what the submit is checked for; null for none. */
export const checkedFor = (names: string[]): string | null =>
  names.length ? `What you submit is checked for: ${joinNames(names)}.` : null;

/** A Check a Decision rested on, as its history entry records it. */
export type DecidingCheck = NonNullable<HistoryDetail["checks"]>[number];

/**
 * A Check's Decision, its rationale and its history entry (docs/assisted-submission.md, A Check
 * that decides): "Terms: Acknowledge, by the check Signed at confidence 92%.", or with several
 * Checks the lowest confidence among them.
 */
export function checkDecidedSentence(d: {
  requirement: string;
  outcome: string;
  checks: DecidingCheck[];
}): string {
  const [only] = d.checks;
  const by =
    d.checks.length === 1 && only
      ? `the check ${only.name} at confidence ${percent(only.confidence)}`
      : `${count(d.checks.length, "check")}, lowest confidence ${percent(Math.min(...d.checks.map((c) => c.confidence)))}`;
  return `${d.requirement}: ${d.outcome}, by ${by}.`;
}

/** The note on a Requirement a Check may decide: no run yet, a sampled run, or any other. */
export const checkDecideNote = ({ ran, sampled }: { ran: boolean; sampled: boolean }): string =>
  !ran
    ? "A check may complete this without a person."
    : sampled
      ? "You are asked because this item was picked for a spot check."
      : "A check looked at this and left it to a person.";

/**
 * A result of a Check among a decision's conditions: the Check's name as authored, and what it
 * found, or `running` while it has not finished on a file of the case.
 */
export interface ShownResult {
  name: string;
  result: CheckRunResult | "running";
  /** A value taken from the very file the Check read: its sentence, "Amount was taken from the quote." */
  taken?: string;
}

/**
 * The Checks' line among a decision's conditions (`checklist`), from the newest result of each
 * Check that ran on the case's current evidence or on the requirement itself, a hidden one left out,
 * and each still running: "The checks found no concern." once every one has finished and none
 * stands in the way; else what does, naming a lone Check, "The check Vendor on quote found a
 * concern.", and counting several, "2 checks could not run.", with any still running last, "The
 * check Vendor on quote is still running." (GitHub's "Some checks haven't completed yet"), the line
 * then marked `running` when that is all it waits for; null when none ran or runs.
 */
function checksLine(results: readonly ShownResult[]): ChecklistLine | null {
  if (results.length === 0) return null;
  const parts = [
    ["concern", "found a concern", "found a concern"],
    ["unsure", "was not sure", "were not sure"],
    ["unavailable", "could not run", "could not run"],
    ["running", "is still running", "are still running"],
  ] as const;
  // Each Check that found something is a thing to look at; one still running is not, but a line
  // that waits on running ones alone is one thing still.
  const found = new Set(
    results
      .filter((r) => r.result === "concern" || r.result === "unsure" || r.result === "unavailable")
      .map((r) => r.name),
  );
  const said = parts.flatMap(([result, one, many]) => {
    const names = [...new Set(results.filter((r) => r.result === result).map((r) => r.name))];
    if (names.length === 0) return [];
    return [
      names.length === 1
        ? `The check ${names[0]} ${one}.`
        : `${count(names.length, "check")} ${many}.`,
    ];
  });
  if (said.length === 0) {
    // A value compared with itself is no agreement: said as taken, never as "no concern" (review B2).
    const taken = [...new Set(results.flatMap((r) => (r.taken ? [r.taken] : [])))];
    const others = results.some((r) => r.result === "clear" && !r.taken);
    const sentence = taken.length
      ? [...taken, ...(others ? ["The other checks found no concern."] : [])].join(" ")
      : "The checks found no concern.";
    return { kind: "checks", met: true, sentence };
  }
  const onlyRunning = results.every((r) => r.result === "running" || r.result === "clear");
  return {
    kind: "checks",
    met: false,
    sentence: said.join(" "),
    ...(onlyRunning ? { running: true } : {}),
    things: Math.max(found.size, 1),
  };
}

/** A decision's conditions with the Checks' line after what it waits for and its evidence. */
export function withChecksLine(
  lines: readonly ChecklistLine[],
  results: readonly ShownResult[],
): ChecklistLine[] {
  const line = checksLine(results);
  if (!line) return [...lines];
  const at = lines.findLastIndex((l) => l.kind === "dependencies" || l.kind === "evidence") + 1;
  return [...lines.slice(0, at), line, ...lines.slice(at)];
}
