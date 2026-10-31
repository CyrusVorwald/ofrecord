import type { AskStanding } from "@ofrecord/schemas";
import { count, lower, stop } from "./text.ts";

/**
 * Return asks as people read them (docs/assisted-submission.md, Return asks): the template that
 * words each ask, the reviewer's line above them, the requester's lead, where each ask stands, and
 * the reviewer's tally of a resubmission. An ask is printed as written, with no full stop added.
 */

/** What an ask is about, as its sentence names it. */
export type AskSubject =
  /** A Check by its name, with its advice. */
  | { check: string; advice?: string | undefined }
  /** A document entry by its role or its type's name; `bound` when a current file of it is added. */
  | { document: string; bound: boolean }
  /** An intake field by its label; `filled` when the Case holds a value for it. */
  | { field: string; filled: boolean };

/**
 * "Replace the quote.", "Add the quote.", "Change Vendor.", or a Check's advice, else "Fix: {name}."
 * A field left empty is "Fill in Tax ID."; a field whose label is a question is answered, "Answer
 * again: Is the vendor new?", or "Answer: Is the vendor new?" while it is empty.
 */
export function askText(subject: AskSubject): string {
  if ("field" in subject) return fieldAsk(subject.field, subject.filled);
  if ("document" in subject)
    return `${subject.bound ? "Replace" : "Add"} the ${lower(subject.document)}.`;
  return subject.advice || stop(`Fix: ${subject.check}`);
}

/** An intake field's ask, by whether its label is a question and whether it holds a value. */
function fieldAsk(label: string, filled: boolean): string {
  if (label.trimEnd().endsWith("?")) return `${filled ? "Answer again" : "Answer"}: ${label}`;
  return stop(`${filled ? "Change" : "Fill in"} ${label}`);
}

/** Above the asks while suggestions run. */
export const ASKS_LINE = "Suggested from your reason. Add any the requester must fix.";
/** Above the asks while no model answers. */
export const ASKS_UNAVAILABLE = "Suggestions are not available. Pick what the requester must fix.";

/** "Ada Approver sent this back and asked for 3 things."; "You" to the reviewer who returned it. */
export const returnedLead = (person: string, you: boolean, n: number): string =>
  `${you ? "You" : person} sent this back and asked for ${count(n, "thing")}.`;

const standings: Record<AskStanding, string> = {
  done: "Done",
  to_do: "Still to do",
  doubt: "This may not answer what the reviewer asked",
  judge: "For the reviewer to judge",
};

/** "Done: Replace the quote.", the ask as written. */
export const askStandingSentence = (standing: AskStanding, ask: string): string =>
  `${standings[standing]}: ${ask}`;

/**
 * The line on a resubmission: how many of `n` asks `person` named were done, "you" when `you`, to
 * the reviewer who returned it, as the lead names them.
 */
export function askTally(person: string, you: boolean, done: number, n: number): string {
  const who = you ? "you" : person;
  if (n === 1)
    return done === 1
      ? `The thing ${who} asked for was done.`
      : `The thing ${who} asked for was not done.`;
  return done === n
    ? `All ${n} things ${who} asked for were done.`
    : `${done} of ${n} things ${who} asked for were done.`;
}
