import type { Finding } from "@ofrecord/schemas";
import {
  appliesWhen,
  capitalize,
  count,
  formatDate,
  joinNames,
  theMilestone,
  theStage,
  WHEN_NEEDED,
  withArticle,
} from "./text.ts";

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

/** The Requirements or Milestones a finding points at: one id, several, or none. */
type Ids = string | string[] | undefined;
const pointing = (key: "requirementIds" | "milestoneIds", ids: Ids) =>
  ids === undefined ? {} : { [key]: [ids].flat() };

/** A finding, pointing at the Requirements and Milestones it names, if any. */
const finding =
  (level: Finding["level"]) =>
  (code: string, message: string, requirementIds?: Ids, milestoneIds?: Ids): Finding => ({
    code,
    level,
    message,
    ...pointing("requirementIds", requirementIds),
    ...pointing("milestoneIds", milestoneIds),
  });
/** What a day counted from a fact is (2): a deadline, or an opening day. */
type Counted = "deadline" | "opens";
const blocking = finding("blocking");
const warning = finding("warning");
const ok = finding("ok");

/** A finding factory for a Check: the message `say` writes from the Check's name and `a`. */
const onCheck =
  (level: Finding["level"]) =>
  <A extends unknown[]>(code: string, say: (check: string, ...a: A) => string) =>
  (c: OnCheck, ...a: A): Finding => ({
    ...finding(level)(code, say(c.check.name, ...a), c.requirement?.id),
    checkIds: [c.check.id],
  });

const blockingCheck = onCheck("blocking");
const warningCheck = onCheck("warning");
const okCheck = onCheck("ok");

/** A blocking finding on a Requirement that asks the people invited for a Party Attribute (2). */
const onParty =
  <A extends unknown[]>(
    code: string,
    say: (requirement: string, attribute: string, ...a: A) => string,
  ) =>
  (requirement: string, attribute: string, id: string, ...a: A): Finding =>
    blocking(code, say(requirement, attribute, ...a), id);

/** Why a case starts without some facts: its intake form asks for none of them and none has a default. */
const unfilled = (intake: string, attributes: string[]): string =>
  attributes.length === 1
    ? `${intake} does not save an answer to it, and it has no default.`
    : attributes.length === 2
      ? `${intake} saves an answer to neither, and neither has a default.`
      : `${intake} saves an answer to none of them, and none has a default.`;

/**
 * The subject a finding on a condition's owner opens with: the condition an Outcome sets on a
 * Requirement, which escalates as an authored Requirement does.
 */
export const conditionSubject = (outcome: string, requirement: string): string =>
  `The condition of ${outcome} on ${requirement}`;

/** Where no Check runs, with no model or a ceiling of off (docs/assisted-submission.md). */
const CHECKS_OFF = "Checks are unavailable in this deployment";
/** The line the Process author reads once while no Check runs, and a run of Checks is refused with. */
export const CHECKS_UNAVAILABLE = `${CHECKS_OFF}.`;

/** One sentence per finding code (docs/process-definition.md, Verification). Only `message` is shown. */
export const findings = {
  dependencyCycle: (a: string, b: string, ids: string[]) =>
    blocking(
      "dependency-cycle",
      a === b ? `${a} waits for itself.` : `${a} and ${b} each wait for the other.`,
      ids,
    ),
  /** `archived`: a form or policy that exists but is archived (wave 7, AU-4), said so. */
  unknownReference: (item: string, name: string, requirementId?: string, archived = false) =>
    blocking(
      "unknown-reference",
      `${item} refers to ${name}, which ${archived ? "is archived. Restore it first" : "does not exist"}.`,
      requirementId,
    ),
  unknownCompletion: (stage: string) =>
    blocking(
      "unknown-reference",
      `${capitalize(theStage(stage))} completes at a milestone that does not exist.`,
    ),
  unsatisfiable: (requirement: string, reason: string, id: string) =>
    blocking("unsatisfiable", `${requirement} can never be satisfied: ${reason}.`, id),
  /**
   * A party's people asked when no case starts with the party (wave 7, authoring B2): nothing fills
   * `attribute` at the start, so the step asks no one unless someone sets it by hand.
   */
  unsatisfiableParty: (i: { requirement: Named; attribute: string; intake: string }) =>
    blocking(
      "unsatisfiable",
      `${i.requirement.name} asks the people invited for ${i.attribute}, but no case starts with ${i.attribute}: ${unfilled(i.intake, [i.attribute])} So no one is asked unless someone sets ${i.attribute} by hand.`,
      i.requirement.id,
    ),
  /**
   * A condition no facts can meet (wave 7, authoring B2): the step is skipped on every case, and
   * each milestone that requires it, named by `milestoneIds`, waits on a step that never applies.
   */
  neverApplies: (requirement: Named, sentence: string, milestoneIds?: string[]) =>
    blocking(
      "never-applies",
      `${requirement.name} applies when ${sentence}, which no case can meet, so it never applies.`,
      requirement.id,
      milestoneIds?.length ? milestoneIds : undefined,
    ),
  /**
   * A condition that holds only once someone sets a fact of the process's own on the case (wave 7,
   * authoring review S5): saveable, since such a fact exists to be set by hand, but said.
   */
  setOnCase: (requirement: Named, attributes: string[]) =>
    warning(
      "set-on-case",
      `${requirement.name} applies only once someone sets ${joinNames(attributes)} on the case.`,
      requirement.id,
    ),
  /** A party's people asked where the party is a fact of the process's own, set on the case by hand. */
  partySetOnCase: (requirement: Named, attribute: string) =>
    warning(
      "set-on-case",
      `${requirement.name} asks the people invited for ${attribute}, so it asks no one until someone sets ${attribute} on the case.`,
      requirement.id,
    ),
  /**
   * A condition that holds only once a fact nothing fills at the start is set (wave 7, authoring
   * B2): every case skips the step unless someone sets the fact by hand.
   */
  neverAppliesUnfilled: (i: {
    requirement: Named;
    sentence: string;
    attributes: string[];
    intake: string;
  }) => {
    const facts = joinNames(i.attributes);
    return blocking(
      "never-applies",
      `${i.requirement.name} applies when ${i.sentence}, but no case starts with ${facts}: ${unfilled(i.intake, i.attributes)} So every case skips ${i.requirement.name} unless someone sets ${facts} by hand.`,
      i.requirement.id,
    );
  },
  mandatoryBypass: (i: { milestone: Named; requirement: Named; enforcement: string }) =>
    blocking(
      "mandatory-bypass",
      `A case can reach ${theMilestone(i.milestone.name)} without ${i.requirement.name}, which is marked as ${i.enforcement}.`,
      i.requirement.id,
      i.milestone.id,
    ),
  /**
   * A step that waits for everything a final milestone requires, so the case has ended before it
   * opens (wave 7, authoring review B1): saveable, since its conditions may skip the milestone, but said.
   */
  opensAfterEnd: (i: { milestone: Named; requirement: Named }) =>
    warning(
      "opens-after-end",
      `${i.requirement.name} opens only after ${theMilestone(i.milestone.name)}, which ends the case, so it is never asked. Make ${theMilestone(i.milestone.name)} require it too.`,
      i.requirement.id,
      i.milestone.id,
    ),
  noFinal: () => blocking("no-final", "No milestone or outcome ends the case."),
  neverSatisfies: (requirement: string, id: string) =>
    blocking("never-satisfies", `${requirement} has no outcome that satisfies it.`, id),
  /** Only a person decides a review or approval (docs/process-definition.md, Verification). */
  nonHumanJudgement: (requirement: string, id: string, kind: string) =>
    blocking(
      "non-human-judgement",
      `${requirement} is ${withArticle(kind)}, so it must be decided by a person.`,
      id,
    ),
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
  /** An access code is for the people invited for a party, who never sign in (wave 7). */
  accessCodeNotParty: (requirement: string, id: string) =>
    blocking(
      "access-code-not-party",
      `${requirement} asks for an access code, which only the people invited for a party enter.`,
      id,
    ),
  /** A task an operation completes is OfRecord's to add, never an author's (wave 7). */
  completedByAuthored: (requirement: string, id: string) =>
    blocking(
      "completed-by-authored",
      `${requirement} is completed by setting an access code, which only OfRecord asks for.`,
      id,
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
  partyAttributeFallback: onParty(
    "party-attribute-fallback",
    (r, a) =>
      `${r} falls back to the people invited for ${a}, but a fallback asks someone in the organization.`,
  ),
  duplicateDocumentRole: (requirement: string, type: string, id: string) =>
    blocking(
      "duplicate-document-role",
      `${requirement} asks for ${type} twice without telling them apart.`,
      id,
    ),
  sodSelfReference: (requirement: string, id: string) =>
    blocking(
      "sod-self-reference",
      `${requirement} cannot require a different decider from itself.`,
      id,
    ),
  sodUnordered: (i: { requirement: Named; other: Named }) =>
    warning(
      "sod-unordered",
      `${i.requirement.name} must be decided by someone other than the decider of ${i.other.name}, but ${i.other.name} may not be decided first.`,
      [i.requirement.id, i.other.id],
    ),
  sodSubmitter: (requirement: string, id: string) =>
    warning(
      "sod-submitter",
      `${requirement} could be decided by the person who submitted the case.`,
      id,
    ),
  /**
   * Too few people could decide a Requirement today, after separation of duties (wave 7, AU-8):
   * dated, and "may", since who submits and who decides are known only once a case runs.
   */
  fewEligible: (i: {
    requirement: Named;
    asOf: Date;
    people: number;
    role?: string;
    needed: number;
    submitter: boolean;
    partners: { name: string; needed: number }[];
  }) => {
    const name = i.requirement.name;
    const holds =
      i.people === 0
        ? `no one holds ${i.role} in this project`
        : `${count(i.people, "person", "people")} ${i.people === 1 ? "holds" : "hold"} ${i.role} in this project`;
    const who =
      i.role === undefined
        ? `${name} asks ${count(i.people, "person", "people")} and needs`
        : `${holds}, and ${name} needs`;
    const apart = [
      ...(i.submitter ? ["the person who submitted the case"] : []),
      ...i.partners.map((p) => `the ${p.needed === 1 ? "decider" : "deciders"} of ${p.name}`),
    ];
    const other = apart.length ? ` by someone other than ${joinNames(apart)}` : "";
    return warning(
      "few-eligible",
      `As of ${formatDate(i.asOf)}, ${who} ${count(i.needed, "decision")}${other}, so it may be left with no one to decide it.${apart.length ? " Name who decides then." : ""}`,
      i.requirement.id,
    );
  },
  /** Staffed today with no fallback named (wave 7, review S8): ok, since it stands once saved. */
  fallbackUnnamed: (i: { requirement: Named; role?: string; fewest: number }) => {
    const when =
      i.role === undefined
        ? i.fewest === 1
          ? "none of the people it asks can decide it"
          : `fewer than ${i.fewest} of the people it asks can decide it`
        : i.fewest === 1
          ? `no one holds ${i.role} in this project`
          : `fewer than ${i.fewest} people hold ${i.role} in this project`;
    return ok(
      "fallback-unnamed",
      `${i.requirement.name} names no fallback: if ${when}, it may be left with no one to decide it.`,
      i.requirement.id,
    );
  },
  sodUnverified: () =>
    ok(
      "sod-unverified",
      "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified.",
    ),
  milestoneRequiresDiscretionary: (i: { milestone: Named; requirement: Named }) =>
    warning(
      "milestone-requires-discretionary",
      `${capitalize(theMilestone(i.milestone.name))} requires ${i.requirement.name}, which is ${WHEN_NEEDED}.`,
      i.requirement.id,
      i.milestone.id,
    ),
  plannableNotDiscretionary: (requirement: string, id: string) =>
    warning(
      "plannable-not-discretionary",
      `${requirement} names who may add it, but it is not ${WHEN_NEEDED}.`,
      id,
    ),
  returnEmpty: (requirement: string, id: string) =>
    warning("return-empty", `${requirement} has a return outcome that returns nothing.`, id),
  returnSelf: (requirement: string, id: string) =>
    blocking("return-self", `${requirement} cannot return itself.`, id),
  stageMembership: (requirement: string, id: string) =>
    blocking("stage-membership", `${requirement} is in more than one stage.`, id),
  /** `parts` as the list reads them: "requirements", "stages", or "milestones". */
  /** An Outline with no section (ADR 0016, section 7). */
  outlineEmpty: (outline: string) =>
    blocking("outline-empty", `The outline ${outline} has no section. Add one.`),
  /** An Outline drafted for a Requirement the definition lacks. */
  outlineUnknownRequirement: (outline: string, requirement: string) =>
    blocking(
      "unknown-reference",
      `The outline ${outline} refers to ${requirement}, which does not exist.`,
    ),
  /** An Outline whose sections share a heading. */
  outlineDuplicateHeading: (outline: string, heading: string) =>
    blocking(
      "outline-duplicate-heading",
      `The outline ${outline} has two sections headed ${heading}.`,
    ),
  /** An Outline's facts block naming something that is not an Attribute of the Object. */
  outlineUnknownFact: (outline: string, slug: string) =>
    blocking(
      "outline-unknown-fact",
      `The outline ${outline} fills the fact ${slug}, which is not an attribute of this object.`,
    ),
  /** A key fact naming no fact of the Case: not an Attribute of the Object (wave 7). */
  keyFactUnknown: (slug: string) =>
    blocking("key-fact-unknown", `The key fact ${slug} is not an attribute of this object.`),
  /** A key fact named twice, which would show twice and leave fewer than four (wave 7). */
  keyFactDuplicate: (slug: string) =>
    blocking("key-fact-duplicate", `The key fact ${slug} is named twice. Name each once.`),
  /** `parts` is the definition's list ("requirements", "tables"), said as a person says it. */
  duplicateId: (parts: string, id: string) =>
    blocking(
      "duplicate-id",
      `Two ${parts === "requirements" ? "steps" : parts} share the id ${id}.`,
    ),
  /** A Requirement that takes an id a Condition's Requirements are given (2). */
  reservedId: (requirement: string, id: string) =>
    blocking("duplicate-id", `${requirement} takes the id ${id}, which conditions use.`),
  /**
   * A part that takes an id an earlier version gave another part of its kind, named `earlier`,
   * said once when the two share a name; it points at a requirement or milestone, as a stage's
   * finding points at none.
   */
  retiredId: (part: Named, kind: "requirement" | "stage" | "milestone", earlier: string) =>
    blocking(
      "duplicate-id",
      `${part.name} takes the id ${part.id}, which an earlier version gave ${earlier === part.name ? `a different ${kind === "requirement" ? "step" : kind}` : earlier}.`,
      kind === "requirement" ? part.id : undefined,
      kind === "milestone" ? part.id : undefined,
    ),
  conditionMissing: (outcome: string, requirement: string, id: string) =>
    blocking(
      "condition-missing",
      `${outcome} on ${requirement} sets a condition but says nothing about it.`,
      id,
    ),
  conditionUnused: (outcome: string, requirement: string, id: string) =>
    warning("condition-unused", `${outcome} on ${requirement} carries a condition it never sets.`, [
      id,
    ]),
  testTypeMismatch: (item: string, attribute: string, type: string, id?: string) =>
    blocking(
      "test-type-mismatch",
      `${item} compares ${attribute} with ${type}, which it is not.`,
      id,
    ),
  ruleOverlap: (table: string, i: number, j: number, conflict: boolean) =>
    blocking(
      conflict ? "rule-conflict" : "rule-overlap",
      `In ${table}, rules ${i} and ${j} ${conflict ? "can apply to the same case with different results" : "can both apply to the same case"}.`,
    ),
  ruleUnreachable: (table: string, i: number) =>
    blocking(
      "rule-unreachable",
      `In ${table}, rule ${i} never applies, because earlier rules apply to every case it matches.`,
    ),
  ruleGap: (table: string, combination: string) =>
    warning("rule-gap", `In ${table}, no rule applies when ${combination}.`),
  /** A day counted from a fact, a deadline's or an opening day's (2), that is not one date. */
  factType: (of: Counted, requirement: string, attribute: string, id: string, list = false) =>
    blocking(
      `${of}-fact-type`,
      `${requirement} counts its ${of === "opens" ? "opening day" : "deadline"} from ${attribute}, which ${list ? "holds several dates" : "is not a date"}.`,
      id,
    ),
  deadlineTwice: (requirement: string, id: string) =>
    blocking("deadline-twice", `${requirement} has two deadlines. Keep one.`, id),
  deadlineEmpty: (requirement: string, attribute: string, id: string) =>
    blocking(
      "deadline-empty",
      `${requirement} counts its deadline from ${attribute} but adds no time to it.`,
      id,
    ),
  opensAfterDeadline: (requirement: string, id: string) =>
    blocking(
      "opens-after-deadline",
      `${requirement} opens after it is due, so it is overdue the day it opens.`,
      id,
    ),
  reminderAfterDeadline: (requirement: string, id: string) =>
    warning(
      "reminder-after-deadline",
      `The first reminder comes after ${requirement} is already due.`,
      id,
    ),
  reviewWithoutDeadline: (requirement: string, id: string) =>
    warning(
      "review-without-deadline",
      `${requirement} has no deadline, so it can wait forever.`,
      id,
    ),
  escalationWithoutDeadline: (requirement: string, id: string) =>
    blocking(
      "escalation-without-deadline",
      `${requirement} escalates after its deadline but has none.`,
      id,
    ),
  escalationUnderAll: (requirement: string, id: string) =>
    blocking(
      "escalation-under-all",
      `${requirement} escalates, but asks everyone it names, so no one it adds can decide it.`,
      id,
    ),
  escalationToSame: (requirement: string, id: string) =>
    warning("escalation-to-same", `${requirement} escalates to the people it already asks.`, id),
  fallbackUnderAll: (requirement: string, id: string) =>
    blocking(
      "fallback-under-all",
      `${requirement} names a fallback, but asks everyone it names, so no one the fallback adds can decide it.`,
      id,
    ),
  fallbackToSame: (requirement: string, id: string) =>
    warning("fallback-to-same", `${requirement} falls back to the people it already asks.`, id),
  fallbackMissing: (requirement: string, id: string) =>
    warning(
      "fallback-missing",
      `${requirement} could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.`,
      id,
    ),
  fallbackWithoutSeparation: (requirement: string, id: string) =>
    warning(
      "fallback-without-separation",
      `${requirement} names a fallback, but no rule of separation of duties can leave it without someone to decide it, so the fallback is never asked.`,
      id,
    ),
  mandatoryHolds: (requirement: string, id: string) =>
    ok("mandatory-holds", `Every approved case passes ${requirement}.`, id),
  applicabilityExplained: (requirement: string, sentence: string, policies: string[], id: string) =>
    ok("applicability-explained", appliesWhen(requirement, sentence, policies), id),
  checkDecidesJudgement: blockingCheck(
    "check-decides-judgement",
    (check, requirement: string, kind: string) =>
      `${check} cannot decide ${requirement}, which is ${withArticle(kind)} and must be decided by a person.`,
  ),
  checkDecideMisplaced: blockingCheck(
    "check-decide-misplaced",
    (check, item: string) => `${check} is set on ${item}, so it can advise or hold but not decide.`,
  ),
  checkCannotSatisfy: blockingCheck(
    "check-cannot-satisfy",
    (check, requirement: string) =>
      `${check} cannot decide ${requirement}, which everyone named must decide.`,
  ),
  checkUnknownInput: blockingCheck(
    "check-unknown-input",
    (check, input: string, owner: string) =>
      `${check} reads ${input}, which ${owner} does not have.`,
  ),
  checkNoInput: blockingCheck(
    "check-no-input",
    (check) => `${check} reads nothing, so it has nothing to answer from.`,
  ),
  checkThresholdRange: blockingCheck(
    "check-threshold-range",
    (check, field: string, value: string) =>
      `${check} has a ${field} of ${value}, which is not between 0 and 1.`,
  ),
  checkThresholdMissing: blockingCheck(
    "check-threshold-missing",
    (check) => `${check} decides on its own, so it needs a threshold.`,
  ),
  checkExpectsUnknown: blockingCheck(
    "check-expects-unknown",
    (check, answer: string) => `${check} expects ${answer}, which its answers do not include.`,
  ),
  checkTooFewChoices: blockingCheck(
    "check-expects-unknown",
    (check) => `${check} needs at least two choices.`,
  ),
  checkCompareType: blockingCheck(
    "check-compare-type",
    (check, type: string, input: string, other: string) =>
      `${check} compares ${type} with ${input}, which is ${other}.`,
  ),
  checkReturnReason: blockingCheck(
    "check-return-reason",
    (check, item: string) => `${check} reads the reviewer's reason, but nothing returns ${item}.`,
  ),
  checkNeverRuns: warningCheck(
    "check-never-runs",
    (check, item: string) => `${check} is set on ${item}, which this process never asks for.`,
  ),
  checkCapped: warningCheck(
    "check-capped",
    (check, setting: string, ceiling: string) =>
      `${check} is set to ${setting}, but this deployment allows ${ceiling} at most.`,
  ),
  checksUnavailable: warningCheck(
    "checks-unavailable",
    (check) => `${CHECKS_OFF}, so ${check} will not run.`,
  ),
  checkUnsupportedAnswer: warningCheck(
    "check-unsupported-answer",
    (check, answer: string) =>
      `${check} asks for ${answer}, which this deployment's model cannot give.`,
  ),
  checkWeakensSeparation: (c: Required<OnCheck>, other: Named): Finding => ({
    ...warning(
      "check-weakens-separation",
      `${c.check.name} may decide ${c.requirement.name}, so ${other.name} will not be compared with a person's decision.`,
      [c.requirement.id, other.id],
    ),
    checkIds: [c.check.id],
  }),
  checkUnproven: warningCheck(
    "check-unproven",
    (check, scored: number, needed: number) =>
      `${check} is set to decide but has ${scored} of the ${needed} scored runs it needs.`,
  ),
  checkSettingRaised: okCheck(
    "check-setting-raised",
    (check, from: string, to: string, hits: number, scored: number) =>
      `${check} moves from ${from} to ${to}. Reviewers agreed with it in ${hits} of ${scored} scored runs.`,
  ),
  checkReads: okCheck(
    "check-reads",
    (check, inputs: string) => `${check} sends ${inputs} to the model this deployment uses.`,
  ),
};
