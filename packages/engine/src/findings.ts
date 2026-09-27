import type { Finding } from "@ofrecord/schemas";
import { joinNames, q, withArticle } from "./text.ts";

/** A named thing a finding points at. */
export interface Named {
  id: string;
  name: string;
}

/** One sentence per finding code (docs/process-definition.md, Verification). Only `message` is shown. */
export const findings = {
  dependencyCycle: (a: string, b: string, ids: string[]): Finding => ({
    code: "dependency-cycle",
    level: "blocking",
    message: a === b ? `${q(a)} waits for itself.` : `${q(a)} and ${q(b)} each wait for the other.`,
    requirementIds: ids,
  }),
  unknownReference: (item: string, name: string, requirementId?: string): Finding => ({
    code: "unknown-reference",
    level: "blocking",
    message: `${q(item)} refers to ${q(name)}, which does not exist.`,
    ...(requirementId ? { requirementIds: [requirementId] } : {}),
  }),
  unsatisfiable: (requirement: string, reason: string, id: string): Finding => ({
    code: "unsatisfiable",
    level: "blocking",
    message: `${q(requirement)} can never be satisfied: ${reason}.`,
    requirementIds: [id],
  }),
  mandatoryBypass: (i: { milestone: Named; requirement: Named; enforcement: string }): Finding => ({
    code: "mandatory-bypass",
    level: "blocking",
    message: `A case can reach ${q(i.milestone.name)} without ${q(i.requirement.name)}, which is marked as ${i.enforcement}.`,
    requirementIds: [i.requirement.id],
    milestoneIds: [i.milestone.id],
  }),
  noFinal: (): Finding => ({
    code: "no-final",
    level: "blocking",
    message: "No milestone or outcome ends the case.",
  }),
  neverSatisfies: (requirement: string, id: string): Finding => ({
    code: "never-satisfies",
    level: "blocking",
    message: `${q(requirement)} has no outcome that satisfies it.`,
    requirementIds: [id],
  }),
  nonHumanJudgement: (requirement: string, kind: string, id: string): Finding => ({
    code: "non-human-judgement",
    level: "blocking",
    message: `${q(requirement)} is ${withArticle(kind)}, so it must be decided by a person.`,
    requirementIds: [id],
  }),
  duplicateDocumentRole: (requirement: string, type: string, id: string): Finding => ({
    code: "duplicate-document-role",
    level: "blocking",
    message: `${q(requirement)} asks for ${q(type)} twice without telling them apart.`,
    requirementIds: [id],
  }),
  sodSelfReference: (requirement: string, id: string): Finding => ({
    code: "sod-self-reference",
    level: "blocking",
    message: `${q(requirement)} cannot require a different decider from itself.`,
    requirementIds: [id],
  }),
  sodUnordered: (i: { requirement: Named; other: Named }): Finding => ({
    code: "sod-unordered",
    level: "warning",
    message: `${q(i.requirement.name)} must be decided by someone other than the decider of ${q(i.other.name)}, but ${q(i.other.name)} may not be decided first.`,
    requirementIds: [i.requirement.id, i.other.id],
  }),
  sodUnverified: (): Finding => ({
    code: "sod-unverified",
    level: "ok",
    message:
      "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not verified.",
  }),
  unreachableMilestone: (i: { milestone: Named; requirement: Named }): Finding => ({
    code: "unreachable-milestone",
    level: "warning",
    message: `${q(i.milestone.name)} requires ${q(i.requirement.name)}, which never applies.`,
    requirementIds: [i.requirement.id],
    milestoneIds: [i.milestone.id],
  }),
  milestoneRequiresDiscretionary: (i: { milestone: Named; requirement: Named }): Finding => ({
    code: "milestone-requires-discretionary",
    level: "warning",
    message: `${q(i.milestone.name)} requires ${q(i.requirement.name)}, which is only added when needed.`,
    requirementIds: [i.requirement.id],
    milestoneIds: [i.milestone.id],
  }),
  returnEmpty: (requirement: string, id: string): Finding => ({
    code: "return-empty",
    level: "warning",
    message: `${q(requirement)} has a return outcome that returns nothing.`,
    requirementIds: [id],
  }),
  returnSelf: (requirement: string, id: string): Finding => ({
    code: "return-self",
    level: "blocking",
    message: `${q(requirement)} cannot return itself.`,
    requirementIds: [id],
  }),
  stageMembership: (requirement: string, id: string): Finding => ({
    code: "stage-membership",
    level: "blocking",
    message: `${q(requirement)} is in more than one stage.`,
    requirementIds: [id],
  }),
  testTypeMismatch: (item: string, attribute: string, type: string, id: string): Finding => ({
    code: "test-type-mismatch",
    level: "blocking",
    message: `${q(item)} compares ${q(attribute)} with ${type}, which it is not.`,
    requirementIds: [id],
  }),
  mandatoryHolds: (requirement: string, id: string): Finding => ({
    code: "mandatory-holds",
    level: "ok",
    message: `Every approved case passes ${q(requirement)}.`,
    requirementIds: [id],
  }),
  applicabilityExplained: (
    requirement: string,
    sentence: string,
    policies: string[],
    id: string,
  ): Finding => ({
    code: "applicability-explained",
    level: "ok",
    message:
      policies.length > 0
        ? `${q(requirement)} applies when ${sentence}, under ${joinNames(policies)}.`
        : `${q(requirement)} applies when ${sentence}.`,
    requirementIds: [id],
  }),
};
