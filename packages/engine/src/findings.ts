import type { Finding, Test, UnaryTest, UnaryTests } from "@ofrecord/schemas";
import { joinNames, q, renderLiteral, withArticle } from "./text.ts";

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
  mandatoryBypass: (
    milestone: string,
    requirement: string,
    enforcement: string,
    rid: string,
    mid: string,
  ): Finding => ({
    code: "mandatory-bypass",
    level: "blocking",
    message: `A case can reach ${q(milestone)} without ${q(requirement)}, which is marked as ${enforcement}.`,
    requirementIds: [rid],
    milestoneIds: [mid],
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
  sodUnordered: (requirement: string, other: string, id: string, otherId: string): Finding => ({
    code: "sod-unordered",
    level: "warning",
    message: `${q(requirement)} must be decided by someone other than the decider of ${q(other)}, but ${q(other)} may not be decided first.`,
    requirementIds: [id, otherId],
  }),
  sodUnverified: (): Finding => ({
    code: "sod-unverified",
    level: "ok",
    message:
      "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not checked.",
  }),
  unreachableMilestone: (
    milestone: string,
    requirement: string,
    mid: string,
    rid: string,
  ): Finding => ({
    code: "unreachable-milestone",
    level: "warning",
    message: `${q(milestone)} requires ${q(requirement)}, which never applies.`,
    requirementIds: [rid],
    milestoneIds: [mid],
  }),
  milestoneRequiresDiscretionary: (
    milestone: string,
    requirement: string,
    mid: string,
    rid: string,
  ): Finding => ({
    code: "milestone-requires-discretionary",
    level: "warning",
    message: `${q(milestone)} requires ${q(requirement)}, which is only added when needed.`,
    requirementIds: [rid],
    milestoneIds: [mid],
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

/** "at least 25,000"; "person"; "not set". */
export function describeUnary(test: UnaryTest): string {
  if (test !== null && typeof test === "object") {
    const value = renderLiteral(test.value);
    switch (test.op) {
      case "<":
        return `less than ${value}`;
      case "<=":
        return `at most ${value}`;
      case ">":
        return `more than ${value}`;
      default:
        return `at least ${value}`;
    }
  }
  return renderLiteral(test);
}

/** "Amount is at least 25,000"; "Category is services or works"; "Urgent is not yes"; "Vendor is set". */
export function describeTests(attribute: string, tests: UnaryTests): string {
  if (tests === "-") return `${attribute} is set`;
  if (Array.isArray(tests)) {
    const parts = tests.map(describeUnary);
    return `${attribute} is ${joinNames(parts, "or")}`;
  }
  const parts = tests.not.map(describeUnary);
  if (parts.length === 1) return `${attribute} is not ${parts[0]}`;
  if (parts.length === 2) return `${attribute} is neither ${parts[0]} nor ${parts[1]}`;
  return `${attribute} is not ${joinNames(parts, "or")}`;
}

export function describeApplicability(
  tests: Test[],
  attributeNames: Record<string, string>,
): string {
  return joinNames(
    tests.map((t) => describeTests(attributeNames[t.attribute] ?? t.attribute, t.is)),
  );
}
