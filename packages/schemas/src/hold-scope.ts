/**
 * What a legal hold must name (ADR 0018, section 8), one rule the API's input and the Place hold
 * form both check, so the form says a problem before it sends: the whole Organization or at least
 * one Case, Meeting, or person, never both, and material days in order. Pure, with no zod, so the
 * web may ship it.
 */
export interface HoldScope {
  whole_organization: boolean;
  case_ids: readonly string[];
  meeting_ids: readonly string[];
  custodian_actor_ids: readonly string[];
  /** Words held wherever they are written, which alone is enough to name. */
  search_terms?: string | null | undefined;
  starts_on?: string | null | undefined;
  ends_on?: string | null | undefined;
}

export interface HoldScopeProblem {
  path: "whole_organization" | "case_ids" | "ends_on";
  message: string;
}

export function holdScopeProblems(v: HoldScope): HoldScopeProblem[] {
  const named = v.case_ids.length + v.meeting_ids.length + v.custodian_actor_ids.length;
  const problems: HoldScopeProblem[] = [];
  if (v.whole_organization && named)
    problems.push({
      path: "whole_organization",
      message: "A hold on the whole organization names no cases, meetings, or people.",
    });
  if (!v.whole_organization && !named && !v.search_terms?.trim())
    problems.push({
      path: "case_ids",
      message: "Choose at least one case, meeting, or person, or words, to hold.",
    });
  if (v.starts_on && v.ends_on && v.ends_on < v.starts_on)
    problems.push({ path: "ends_on", message: "The last day is on or after the first." });
  return problems;
}
