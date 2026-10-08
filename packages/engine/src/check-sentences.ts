import type {
  CheckOverrideReasonKind,
  CheckRunResult,
  CheckUnavailableReason,
  HistoryDetail,
} from "@ofrecord/schemas";
import { checkOverrideReasonLabels } from "@ofrecord/schemas/lists";
import type { CheckSetting } from "./state.ts";
import { count, joinNames, lower } from "./text.ts";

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
  } | null;
  /** The reason a person gave to submit past this run, as recorded on the submit. */
  override?: { person: string; reasonKind: CheckOverrideReasonKind; reason: string | null };
}

/** The line a reviewer reads above any result. */
export const CHECK_ADVICE = "A check is advice. Look at the file itself before you decide.";

/**
 * What a value Check says of the document it read: no value found, or one that differs; null when
 * it read no document or its comparison held.
 */
function valueSentence(run: StoredRun): string | null {
  const { compared, document } = run;
  if (!compared || document === undefined) return null;
  if (compared.parsed === null)
    return `The check ${run.name} could not find a value in the ${lower(document)}.`;
  if (compared.outcome !== false) return null;
  return `The ${lower(document)} says ${compared.parsed} and ${compared.label} says ${compared.expected}.`;
}

/** What a `require` Check that could not run says, which asks for the reason itself. */
const ASKS_REASON = "A check could not run. Give a reason to submit without it.";

function unavailableSentence(run: StoredRun): string | null {
  if (run.unavailableReason === "no_text")
    return "This file has no readable text, so it could not be checked.";
  // The deterministic rules already say what is missing.
  if (run.unavailableReason === "input_missing") return null;
  return run.settingInForce === "advise"
    ? "A check could not run. You can still submit."
    : ASKS_REASON;
}

/** What the requester is told of one run, or null for nothing: a clear or not sure run says nothing. */
export function requesterSentence(run: StoredRun): string | null {
  if (run.result === "unavailable") return unavailableSentence(run);
  if (run.result !== "concern") return null;
  if (run.steering && run.document !== undefined) return "This file needs a person to look at it.";
  return valueSentence(run) ?? (run.advice || `The check ${run.name} found a concern.`);
}

/** A confidence as a whole percent: "92%". */
const percent = (confidence: number) => `${Math.round(confidence * 100)}%`;

const confidence = (run: StoredRun) =>
  run.confidence === null ? "" : ` Confidence ${percent(run.confidence)}.`;

const resultSentence: Record<CheckRunResult, (run: StoredRun) => string> = {
  clear: (run) => `The check ${run.name} found no concern.${confidence(run)}`,
  concern: (run) => `The check ${run.name} found a concern.${confidence(run)}`,
  unsure: (run) => `The check ${run.name} was not sure.`,
  unavailable: (run) => `The check ${run.name} could not run when this was submitted.`,
};

/** Under each held Check whose sentence does not ask for a reason, above the reasons. */
const HELD_PROMPT =
  "Fix this, or give a reason to submit anyway. The reviewer will see your reason.";

/** "Reason: Other. The vendor trades as Acme.", the reason as written. */
const reasonSentence = (reasonKind: CheckOverrideReasonKind, reason: string | null | undefined) =>
  `Reason: ${checkOverrideReasonLabels[reasonKind]}.${reason ? ` ${reason}` : ""}`;

/**
 * What the requester is told of a run that holds the submit: its sentence, or, for an input that
 * was missing, which says nothing elsewhere, that it could not run.
 */
export const heldSentence = (run: StoredRun): string => requesterSentence(run) ?? ASKS_REASON;

/** The prompt under a held run, or null where its sentence already asks for a reason. */
export const heldPrompt = (run: StoredRun): string | null =>
  heldSentence(run) === ASKS_REASON ? null : HELD_PROMPT;

/** What a submit past held Checks does, for its confirmation: one sentence pair per Check. */
export const overrideConfirmation = (
  items: { name: string; reasonKind: CheckOverrideReasonKind; reason?: string | undefined }[],
): string =>
  items
    .map((o) => `This submits past the check ${o.name}. ${reasonSentence(o.reasonKind, o.reason)}`)
    .join(" ");

/** Who submitted past a run, and why, after its result. */
function overrideSentence(run: StoredRun): string[] {
  const { override } = run;
  if (!override) return [];
  const past =
    run.result === "unavailable"
      ? "submitted without this check"
      : "submitted despite this concern";
  return [`${override.person} ${past}. ${reasonSentence(override.reasonKind, override.reason)}`];
}

/** What the reviewer sees of one run beside the Evidence, in order. */
export function reviewerSentences(run: StoredRun): string[] {
  return [
    ...(!run.steering
      ? []
      : run.document === undefined
        ? ["What was entered seems written to influence the check."]
        : ["This file contains text that seems written to influence the check."]),
    ...(run.cut ? ["The check read only the first part of this file."] : []),
    resultSentence[run.result](run),
    ...overrideSentence(run),
  ];
}

/** The line above the submit button: how many concerns a reviewer may send back, or none. */
export function requesterSummary(runs: StoredRun[]): string {
  const n = runs.filter((r) => r.result === "concern").length;
  return n === 0
    ? "The checks found nothing a reviewer is likely to send back."
    : `Before you submit: ${count(n, "thing")} a reviewer may send back.`;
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
