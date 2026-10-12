import type { CaseState } from "../state.ts";
import { theMilestone } from "../text.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/**
 * Display names for ids, with a fallback. The maps come
 * from the Case state (`state.names`) or, for a history entry, from the caller's `HistoryNames`.
 * An explanation shown to a reader calls that reader "you" (DECISIONS.md), so an Actor who is the
 * reader is named so; a sentence that opens with the name capitalizes it.
 */
export const actorName = (actors: Record<string, string>, id: string, reader?: string): string =>
  id === reader ? "you" : (actors[id] ?? "someone");

/** A name from a map by id, or the id itself when the map does not name it. */
export const nameOrId = (names: Record<string, string>, id: string): string => names[id] ?? id;

export const requirementName = (analysis: CaseAnalysis, id: string): string =>
  analysis.requirements.get(id)?.spec.name ?? analysis.normalized.requirements.get(id)?.name ?? id;

export const milestoneName = (analysis: CaseAnalysis, id: string): string =>
  analysis.normalized.milestones.get(id)?.name ?? id;

/** The Requirements and Milestones a blocked Requirement waits for, as names. */
export function dependencyNames(analysis: CaseAnalysis, a: RequirementAnalysis): string[] {
  return [
    ...a.blockedByRequirements.map((id) => requirementName(analysis, id)),
    ...a.blockedByMilestones.map((id) => theMilestone(milestoneName(analysis, id))),
  ];
}

/** Everything a blocked Requirement waits for: dependencies, then Returns awaiting resubmission. */
export function waitsFor(analysis: CaseAnalysis, a: RequirementAnalysis): string[] {
  return [
    ...dependencyNames(analysis, a),
    ...a.pendingReturns.map(
      (r) => `${requirementName(analysis, r.requirementId)} to be resubmitted`,
    ),
  ];
}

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
