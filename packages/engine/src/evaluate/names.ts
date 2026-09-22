import type { CaseState } from "../state.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** Display names for ids, with the id as the fallback; the one place a sentence looks a name up. */
export const actorName = (state: CaseState, id: string): string =>
  state.names.actors[id] ?? "Someone";

export const attributeName = (state: CaseState, slug: string): string =>
  state.names.attributes[slug] ?? slug;

export const requirementName = (analysis: CaseAnalysis, id: string): string =>
  analysis.requirements.get(id)?.spec.name ?? analysis.normalized.requirements.get(id)?.name ?? id;

export const milestoneName = (analysis: CaseAnalysis, id: string): string =>
  analysis.normalized.milestones.get(id)?.name ?? id;

/** The Requirements and Milestones a blocked Requirement waits for, as names. */
export function dependencyNames(analysis: CaseAnalysis, a: RequirementAnalysis): string[] {
  return [
    ...a.blockedByRequirements.map((id) => requirementName(analysis, id)),
    ...a.blockedByMilestones.map((id) => `the ${milestoneName(analysis, id)} milestone`),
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
