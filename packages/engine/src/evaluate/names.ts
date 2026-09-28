import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/**
 * Display names for ids, with a fallback; the one place a sentence looks a name up. The maps come
 * from the Case state (`state.names`) or, for a history entry, from the caller's `HistoryNames`.
 * An explanation shown to a reader calls that reader "you" (DECISIONS.md), so an Actor who is the
 * reader is named so; a sentence that opens with the name capitalizes it.
 */
export const actorName = (actors: Record<string, string>, id: string, reader?: string): string =>
  id === reader ? "you" : (actors[id] ?? "Someone");

/** A name from a map by id, or the id itself when the map does not name it. */
export const nameOrId = (names: Record<string, string>, id: string): string => names[id] ?? id;

export const attributeName = (attributes: Record<string, string>, slug: string): string =>
  nameOrId(attributes, slug);

export const requirementName = (analysis: CaseAnalysis, id: string): string =>
  analysis.requirements.get(id)?.spec.name ?? analysis.normalized.requirements.get(id)?.name ?? id;

export const milestoneName = (analysis: CaseAnalysis, id: string): string =>
  analysis.normalized.milestones.get(id)?.name ?? id;

/** "the Approved milestone": how every sentence names a Milestone. */
export const theMilestone = (name: string): string => `the ${name} milestone`;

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
