import type { CaseState } from "../state.ts";
import { formatDate, humanizeKey, lower, theMilestone } from "../text.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** An Actor no longer found, or one the reader may not see, where a sentence or a heading names them. */
export const SOMEONE = "Someone";

/**
 * The one wording of a Requirement no one is able to act on, which the Case page, a list row, the
 * headline, the blockers, a preview, and the notice and inbox line share: "No one is currently
 * able to act on Budget review."
 */
export const NO_ONE_ABLE = "no one is currently able to act on";

/**
 * Display names for ids, with a fallback. The maps come
 * from the Case state (`state.names`) or, for a history entry, from the caller's `HistoryNames`.
 * An explanation shown to a reader calls that reader "you" (DECISIONS.md), so an Actor who is the
 * reader is named so; a sentence that opens with the name capitalizes it.
 */
export const actorName = (actors: Record<string, string>, id: string, reader?: string): string =>
  id === reader ? "you" : (actors[id] ?? lower(SOMEONE));

/** A name from a map by id, or the id itself when the map does not name it. */
export const nameOrId = (names: Record<string, string>, id: string): string => names[id] ?? id;

/** A Requirement's name, or its id made readable where the definition does not name it. */
export const requirementName = (analysis: CaseAnalysis, id: string): string =>
  analysis.requirements.get(id)?.spec.name ??
  analysis.normalized.requirements.get(id)?.name ??
  humanizeKey(id);

/**
 * How a sentence names a step it is about (clarity critique: "… before the order goes out. is
 * waiting on you."): a Condition's parts are named by the decider's words, a sentence of their own,
 * so a sentence about one names it by the step the condition was set on, "Condition on Legal
 * review", and its verification "Condition check on Legal review", the words themselves said after
 * it; any other step by its name.
 */
export function stepSubject(
  id: string,
  name: string,
  nameOf: (id: string) => string | undefined,
): string {
  const part = /^(.+)-condition-[1-9]\d*-(provide|verify)$/.exec(id);
  if (!part) return name;
  const base = part[1] as string;
  const on = nameOf(base) ?? humanizeKey(base);
  return part[2] === "verify" ? `Condition check on ${on}` : `Condition on ${on}`;
}

/** A Milestone's name, or its id made readable where the definition does not name it. */
export const milestoneName = (analysis: CaseAnalysis, id: string): string =>
  analysis.normalized.milestones.get(id)?.name ?? humanizeKey(id);

const dependencies = (analysis: CaseAnalysis, a: RequirementAnalysis): string[] => [
  ...a.blockedByRequirements.map((id) => requirementName(analysis, id)),
  ...a.blockedByMilestones.map((id) => theMilestone(milestoneName(analysis, id))),
];

const returns = (analysis: CaseAnalysis, a: RequirementAnalysis): string[] =>
  a.pendingReturns.map((r) => `${requirementName(analysis, r.requirementId)} to be resubmitted`);

/** The Requirements and Milestones a blocked Requirement waits for, as names, then its opening day (2). */
export const dependencyNames = (analysis: CaseAnalysis, a: RequirementAnalysis): string[] => [
  ...dependencies(analysis, a),
  ...(a.blockedUntil ? [formatDate(a.blockedUntil)] : []),
];

/** Everything a blocked Requirement waits for: dependencies and its opening day, then Returns awaiting resubmission. */
export const waitsFor = (analysis: CaseAnalysis, a: RequirementAnalysis): string[] => [
  ...dependencyNames(analysis, a),
  ...returns(analysis, a),
];

/**
 * What holds a blocked Requirement besides its opening day. A waiver or removal passes none of
 * these; a day alone holds neither back, since it waits on no Requirement (2).
 */
export const heldBy = (analysis: CaseAnalysis, a: RequirementAnalysis): string[] => [
  ...dependencies(analysis, a),
  ...returns(analysis, a),
];

/**
 * How an External Participant is named on a Member's surface (2; docs/case-model.md, Evaluation):
 * "Dana Reyes of Ferncliff Housing Alliance", or the display name alone when the Party is a person
 * or bears the same name. The service names every participant in `names.actors` by it, so the
 * headline, history, My work, and the Audit package agree.
 */
export const participantLabel = (
  displayName: string,
  partyName: string | null,
  partyIsPerson = false,
): string =>
  !partyName || partyIsPerson || partyName === displayName
    ? displayName
    : `${displayName} of ${partyName}`;

/**
 * The Party a Requirement asks the people of (2): the Record its policy's Attribute names now, with
 * its display name, while its policy is in force; undefined otherwise.
 */
export function partyOf(
  a: RequirementAnalysis,
  state: CaseState,
): { recordId: string; name: string } | undefined {
  const policy = a.spec.assignment;
  if (!("partyAttribute" in policy) || a.reassignment?.actorIds) return undefined;
  const id = state.facts[policy.partyAttribute];
  const name = typeof id === "string" ? state.names.parties?.[id] : undefined;
  return typeof id === "string" && name ? { recordId: id, name } : undefined;
}

/**
 * The Party a Requirement asks while no one of it is invited, whether or not its escalation has
 * since asked someone in the organization (2).
 */
export const uninvitedPartyOf = (a: RequirementAnalysis, state: CaseState) =>
  (state.eligibility[a.id] ?? []).length === 0 ? partyOf(a, state) : undefined;

/** "No one at Ferncliff Housing Alliance is invited." (2) */
export const noOneInvitedSentence = (party: string): string => `No one at ${party} is invited.`;

/** A Member's file on a participant's page, by the Organization and never the Member (2). */
export const addedByOrganization = (organization: string): string => `Added by ${organization}.`;

/**
 * Disable's confirmation (2), from what disabling the person would close, counted as the repair
 * closes it: the open Cases that ask them, and how many of those would then wait on no one.
 * "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them wait on no one
 * until someone else is invited."
 */
export function disableConfirmation(name: string, cases: number, unasked: number): string {
  const these =
    cases === 1 ? "the open case that asks them" : `the ${cases} open cases that ask them`;
  const what =
    cases === 0
      ? "no open case asks them"
      : unasked === 0
        ? `${these} still ${cases === 1 ? "asks" : "ask"} someone else`
        : `${unasked === cases ? these : `${unasked} of ${these}`} ${unasked === 1 ? "waits" : "wait"} on no one until someone else is invited`;
  return `Disable ${name}. Their links stop working, and ${what}.`;
}

/**
 * Remove's confirmation (wave 7, admin walkthrough 3.5), as disable's is, from what removing the
 * member would change: the open cases waiting on them and how many would then wait on no one, then
 * the webhooks and chat accounts it turns off, under the question that names them: "Riley Requester
 * can no longer sign in, and 1 of the 3 open cases waiting on them waits on no one until someone else holds the role."
 */
export function removeConfirmation(
  name: string,
  counts: { open_cases: number; unasked_cases: number; webhooks: number; chat_accounts: number },
): string {
  const off = [
    turnedOff(counts.webhooks, "webhook", "stops", "stop"),
    chatOff(counts.chat_accounts),
  ];
  return `${name} can no longer sign in, and ${waitingOnThem(counts.open_cases, counts.unasked_cases)}.${off.join("")}`;
}

/** What removing a member does to the open cases waiting on them, as disable's sentence words it. */
function waitingOnThem(cases: number, unasked: number): string {
  if (cases === 0) return "no open case waits on them";
  const these =
    cases === 1 ? "the open case waiting on them" : `the ${cases} open cases waiting on them`;
  if (unasked === 0) return `${these} still ${cases === 1 ? "waits" : "wait"} on someone else`;
  const which = unasked === cases ? these : `${unasked} of ${these}`;
  return `${which} ${unasked === 1 ? "waits" : "wait"} on no one until someone else holds the role`;
}

const turnedOff = (n: number, noun: string, one: string, many: string) =>
  n === 0 ? "" : n === 1 ? ` Their ${noun} ${one}.` : ` Their ${n} ${noun}s ${many}.`;
const chatOff = (n: number) =>
  n === 0
    ? ""
    : ` Their ${n === 1 ? "chat account stops" : "chat accounts stop"} deciding for them.`;
