import type { Finding } from "@ofrecord/schemas";
import { capitalize, count, joinNames, theMilestone, withArticle } from "./text.ts";

/** A named thing a finding points at. */
interface Named {
  id: string;
  name: string;
}

/** A Check a finding points at, and the Requirement it is attached to, if any. */
interface OnCheck {
  check: Named;
  requirement?: Named;
}

/** A finding factory for a Check: the message `say` writes from the Check's name and `a`. */
const onCheck =
  <A extends unknown[]>(
    code: string,
    level: Finding["level"],
    say: (check: string, ...a: A) => string,
  ) =>
  (c: OnCheck, ...a: A): Finding => ({
    code,
    level,
    message: say(c.check.name, ...a),
    checkIds: [c.check.id],
    ...(c.requirement ? { requirementIds: [c.requirement.id] } : {}),
  });

/** A blocking finding on a Requirement that asks the people invited for a Party Attribute (2). */
const onParty =
  <A extends unknown[]>(
    code: string,
    say: (requirement: string, attribute: string, ...a: A) => string,
  ) =>
  (requirement: string, attribute: string, id: string, ...a: A): Finding => ({
    code,
    level: "blocking",
    message: say(requirement, attribute, ...a),
    requirementIds: [id],
  });

/** One sentence per finding code (docs/process-definition.md, Verification). Only `message` is shown. */
export const findings = {
  dependencyCycle: (a: string, b: string, ids: string[]): Finding => ({
    code: "dependency-cycle",
    level: "blocking",
    message: a === b ? `${a} waits for itself.` : `${a} and ${b} each wait for the other.`,
    requirementIds: ids,
  }),
  unknownReference: (item: string, name: string, requirementId?: string): Finding => ({
    code: "unknown-reference",
    level: "blocking",
    message: `${item} refers to ${name}, which does not exist.`,
    ...(requirementId ? { requirementIds: [requirementId] } : {}),
  }),
  unknownCompletion: (stage: string): Finding => ({
    code: "unknown-reference",
    level: "blocking",
    message: `The ${stage} stage completes at a milestone that does not exist.`,
  }),
  unsatisfiable: (requirement: string, reason: string, id: string): Finding => ({
    code: "unsatisfiable",
    level: "blocking",
    message: `${requirement} can never be satisfied: ${reason}.`,
    requirementIds: [id],
  }),
  mandatoryBypass: (i: { milestone: Named; requirement: Named; enforcement: string }): Finding => ({
    code: "mandatory-bypass",
    level: "blocking",
    message: `A case can reach ${theMilestone(i.milestone.name)} without ${i.requirement.name}, which is marked as ${i.enforcement}.`,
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
    message: `${requirement} has no outcome that satisfies it.`,
    requirementIds: [id],
  }),
  nonHumanJudgement: (requirement: string, kind: string, id: string): Finding => ({
    code: "non-human-judgement",
    level: "blocking",
    message: `${requirement} is ${withArticle(kind)}, so it must be decided by a person.`,
    requirementIds: [id],
  }),
  /** A Party's people may submit or acknowledge only (2; docs/process-definition.md, Verification). */
  partyAttributeJudgement: onParty(
    "party-attribute-judgement",
    (r, a, kind: string) =>
      `${r} is ${withArticle(kind)}, so it cannot ask the people invited for ${a}.`,
  ),
  partyAttributeNotParty: onParty(
    "party-attribute-not-party",
    (r, a) => `${r} asks the people invited for ${a}, but ${a} does not name a party.`,
  ),
  partyAttributeVerifier: onParty(
    "party-attribute-verifier",
    (r, a, outcome: string) =>
      `${outcome} on ${r} has the people invited for ${a} verify its condition, which someone in the organization must do.`,
  ),
  partyAttributeSatisfaction: onParty(
    "party-attribute-satisfaction",
    (r, a) => `${r} asks the people invited for ${a}, so one of them must be enough to satisfy it.`,
  ),
  partyAttributeSignIn: onParty(
    "party-attribute-sign-in",
    (r, a) => `${r} requires sign-in, which the people invited for ${a} never do.`,
  ),
  partyAttributeHeldCheck: onParty(
    "party-attribute-held-check",
    (r, a, check: string) =>
      `${r} asks the people invited for ${a}, who see no checks, so ${check} may only advise.`,
  ),
  partyAttributeEscalation: onParty(
    "party-attribute-escalation",
    (r, a) =>
      `${r} escalates to the people invited for ${a}, but an escalation asks someone in the organization.`,
  ),
  duplicateDocumentRole: (requirement: string, type: string, id: string): Finding => ({
    code: "duplicate-document-role",
    level: "blocking",
    message: `${requirement} asks for ${type} twice without telling them apart.`,
    requirementIds: [id],
  }),
  sodSelfReference: (requirement: string, id: string): Finding => ({
    code: "sod-self-reference",
    level: "blocking",
    message: `${requirement} cannot require a different decider from itself.`,
    requirementIds: [id],
  }),
  sodUnordered: (i: { requirement: Named; other: Named }): Finding => ({
    code: "sod-unordered",
    level: "warning",
    message: `${i.requirement.name} must be decided by someone other than the decider of ${i.other.name}, but ${i.other.name} may not be decided first.`,
    requirementIds: [i.requirement.id, i.other.id],
  }),
  sodSubmitter: (requirement: string, id: string): Finding => ({
    code: "sod-submitter",
    level: "warning",
    message: `${requirement} could be decided by the person who submitted the case.`,
    requirementIds: [id],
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
    message: `${capitalize(theMilestone(i.milestone.name))} requires ${i.requirement.name}, which never applies.`,
    requirementIds: [i.requirement.id],
    milestoneIds: [i.milestone.id],
  }),
  milestoneRequiresDiscretionary: (i: { milestone: Named; requirement: Named }): Finding => ({
    code: "milestone-requires-discretionary",
    level: "warning",
    message: `${capitalize(theMilestone(i.milestone.name))} requires ${i.requirement.name}, which is only added when needed.`,
    requirementIds: [i.requirement.id],
    milestoneIds: [i.milestone.id],
  }),
  plannableNotDiscretionary: (requirement: string, id: string): Finding => ({
    code: "plannable-not-discretionary",
    level: "warning",
    message: `${requirement} names who may add it, but it is not discretionary.`,
    requirementIds: [id],
  }),
  returnEmpty: (requirement: string, id: string): Finding => ({
    code: "return-empty",
    level: "warning",
    message: `${requirement} has a return outcome that returns nothing.`,
    requirementIds: [id],
  }),
  returnSelf: (requirement: string, id: string): Finding => ({
    code: "return-self",
    level: "blocking",
    message: `${requirement} cannot return itself.`,
    requirementIds: [id],
  }),
  stageMembership: (requirement: string, id: string): Finding => ({
    code: "stage-membership",
    level: "blocking",
    message: `${requirement} is in more than one stage.`,
    requirementIds: [id],
  }),
  /** `parts` as the list reads them: "requirements", "stages", or "milestones". */
  duplicateId: (parts: string, id: string): Finding => ({
    code: "duplicate-id",
    level: "blocking",
    message: `Two ${parts} share the id ${id}.`,
  }),
  /** A Requirement that takes an id a Condition's Requirements are given (2). */
  reservedId: (requirement: string, id: string): Finding => ({
    code: "duplicate-id",
    level: "blocking",
    message: `${requirement} takes the id ${id}, which conditions use.`,
  }),
  conditionMissing: (outcome: string, requirement: string, id: string): Finding => ({
    code: "condition-missing",
    level: "blocking",
    message: `${outcome} on ${requirement} sets a condition but says nothing about it.`,
    requirementIds: [id],
  }),
  conditionUnused: (outcome: string, requirement: string, id: string): Finding => ({
    code: "condition-unused",
    level: "warning",
    message: `${outcome} on ${requirement} carries a condition it never sets.`,
    requirementIds: [id],
  }),
  testTypeMismatch: (item: string, attribute: string, type: string, id?: string): Finding => ({
    code: "test-type-mismatch",
    level: "blocking",
    message: `${item} compares ${attribute} with ${type}, which it is not.`,
    ...(id ? { requirementIds: [id] } : {}),
  }),
  ruleOverlap: (table: string, i: number, j: number, conflict: boolean): Finding => ({
    code: conflict ? "rule-conflict" : "rule-overlap",
    level: "blocking",
    message: `In ${table}, rules ${i} and ${j} ${conflict ? "can apply to the same case with different results" : "can both apply to the same case"}.`,
  }),
  ruleUnreachable: (table: string, i: number): Finding => ({
    code: "rule-unreachable",
    level: "blocking",
    message: `In ${table}, rule ${i} never applies, because earlier rules apply to every case it matches.`,
  }),
  ruleGap: (table: string, combination: string): Finding => ({
    code: "rule-gap",
    level: "warning",
    message: `In ${table}, no rule applies when ${combination}.`,
  }),
  deadlineFactType: (requirement: string, attribute: string, id: string, list?: true): Finding => ({
    code: "deadline-fact-type",
    level: "blocking",
    message: `${requirement} counts its deadline from ${attribute}, which ${list ? "holds several dates" : "is not a date"}.`,
    requirementIds: [id],
  }),
  deadlineTwice: (requirement: string, id: string): Finding => ({
    code: "deadline-twice",
    level: "blocking",
    message: `${requirement} has two deadlines. Keep one.`,
    requirementIds: [id],
  }),
  reminderAfterDeadline: (requirement: string, id: string): Finding => ({
    code: "reminder-after-deadline",
    level: "warning",
    message: `The first reminder comes after ${requirement} is already due.`,
    requirementIds: [id],
  }),
  reviewWithoutDeadline: (requirement: string, id: string): Finding => ({
    code: "review-without-deadline",
    level: "warning",
    message: `${requirement} has no deadline, so it can wait forever.`,
    requirementIds: [id],
  }),
  deadlineEmpty: (requirement: string, attribute: string, id: string): Finding => ({
    code: "deadline-empty",
    level: "blocking",
    message: `${requirement} is due 0 days after ${attribute}.`,
    requirementIds: [id],
  }),
  escalationWithoutDeadline: (requirement: string, id: string): Finding => ({
    code: "escalation-without-deadline",
    level: "blocking",
    message: `${requirement} escalates after its deadline but has none.`,
    requirementIds: [id],
  }),
  escalationUnderAll: (requirement: string, id: string): Finding => ({
    code: "escalation-under-all",
    level: "blocking",
    message: `${requirement} escalates, but asks everyone it names, so no one it adds can decide it.`,
    requirementIds: [id],
  }),
  escalationToSame: (requirement: string, id: string): Finding => ({
    code: "escalation-to-same",
    level: "warning",
    message: `${requirement} escalates to the people it already asks.`,
    requirementIds: [id],
  }),
  mandatoryHolds: (requirement: string, id: string): Finding => ({
    code: "mandatory-holds",
    level: "ok",
    message: `Every approved case passes ${requirement}.`,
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
        ? `${requirement} applies when ${sentence}, under ${joinNames(policies)}.`
        : `${requirement} applies when ${sentence}.`,
    requirementIds: [id],
  }),
  checkDecidesJudgement: onCheck(
    "check-decides-judgement",
    "blocking",
    (check, requirement: string, kind: string) =>
      `${check} cannot decide ${requirement}, which is ${withArticle(kind)} and must be decided by a person.`,
  ),
  checkDecideMisplaced: onCheck(
    "check-decide-misplaced",
    "blocking",
    (check, item: string) =>
      `${check} is attached to ${item}, so it can advise or hold but not decide.`,
  ),
  checkCannotSatisfy: onCheck(
    "check-cannot-satisfy",
    "blocking",
    (check, requirement: string) =>
      `${check} cannot decide ${requirement}, which everyone named must decide.`,
  ),
  checkUnknownInput: onCheck(
    "check-unknown-input",
    "blocking",
    (check, input: string, owner: string) =>
      `${check} reads ${input}, which ${owner} does not have.`,
  ),
  checkNoInput: onCheck(
    "check-no-input",
    "blocking",
    (check) => `${check} reads nothing, so it has nothing to answer from.`,
  ),
  checkThresholdRange: onCheck(
    "check-threshold-range",
    "blocking",
    (check, field: string, value: string) =>
      `${check} has a ${field} of ${value}, which is not between 0 and 1.`,
  ),
  checkThresholdMissing: onCheck(
    "check-threshold-missing",
    "blocking",
    (check) => `${check} decides on its own, so it needs a threshold.`,
  ),
  checkExpectsUnknown: onCheck(
    "check-expects-unknown",
    "blocking",
    (check, answer: string) => `${check} expects ${answer}, which is not one of its answers.`,
  ),
  checkTooFewChoices: onCheck(
    "check-expects-unknown",
    "blocking",
    (check) => `${check} needs at least two choices.`,
  ),
  checkCompareType: onCheck(
    "check-compare-type",
    "blocking",
    (check, type: string, input: string, other: string) =>
      `${check} compares ${type} with ${input}, which is ${other}.`,
  ),
  checkReturnReason: onCheck(
    "check-return-reason",
    "blocking",
    (check, item: string) => `${check} reads the reviewer's reason, but nothing returns ${item}.`,
  ),
  checkNeverRuns: onCheck(
    "check-never-runs",
    "warning",
    (check, item: string) => `${check} is attached to ${item}, which this process never asks for.`,
  ),
  checkCapped: onCheck(
    "check-capped",
    "warning",
    (check, setting: string, ceiling: string) =>
      `${check} is set to ${setting}, but this deployment allows ${ceiling} at most.`,
  ),
  checksUnavailable: onCheck(
    "checks-unavailable",
    "warning",
    (check) => `Checks are unavailable in this deployment, so ${check} will not run.`,
  ),
  checkUnsupportedAnswer: onCheck(
    "check-unsupported-answer",
    "warning",
    (check, answer: string) =>
      `${check} asks for ${answer}, which this deployment's model cannot give.`,
  ),
  checkWeakensSeparation: (c: Required<OnCheck>, other: Named): Finding => ({
    code: "check-weakens-separation",
    level: "warning",
    message: `${c.check.name} may decide ${c.requirement.name}, so ${other.name} will not be compared with a person's decision.`,
    checkIds: [c.check.id],
    requirementIds: [c.requirement.id, other.id],
  }),
  checkUnproven: onCheck(
    "check-unproven",
    "warning",
    (check, scored: number) =>
      `${check} is set to decide but has ${count(scored, "scored submission")}.`,
  ),
  checkSettingRaised: onCheck(
    "check-setting-raised",
    "ok",
    (check, from: string, to: string, hits: number, scored: number) =>
      `${check} moves from ${from} to ${to}. Reviewers agreed with it in ${hits} of ${scored} scored runs.`,
  ),
  checkReads: onCheck(
    "check-reads",
    "ok",
    (check, inputs: string) => `${check} sends ${inputs} to the model this deployment uses.`,
  ),
};
