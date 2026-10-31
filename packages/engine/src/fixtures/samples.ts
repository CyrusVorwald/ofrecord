import type { Finding, Refusal } from "@ofrecord/schemas";
import { findings } from "../findings.ts";
import { refusals } from "../refusals.ts";
import { at } from "./state.ts";
import { name } from "./writing.ts";

/**
 * A sample of every finding and refusal the engine writes, by its factory, each factory's every
 * form: the compiler refuses a factory with no sample. writing.test.ts checks each by the writing
 * rules; findings.test.ts and refusals.test.ts pin what each says.
 */
const r = { id: "r", name: name.requirement };
const o = { id: "o", name: name.other };
const m = { id: "m", name: name.milestone };
const c = { check: { id: "c", name: name.check } };
const onR = { ...c, requirement: r };

export const findingSamples = {
  dependencyCycle: [
    findings.dependencyCycle(r.name, o.name, ["r", "o"]),
    findings.dependencyCycle(r.name, r.name, ["r"]),
  ],
  unknownReference: [
    findings.unknownReference(r.name, name.role, "r"),
    findings.unknownReference(r.name, name.form, "r", true),
  ],
  unknownCompletion: [findings.unknownCompletion(name.other)],
  unsatisfiable: [findings.unsatisfiable(r.name, "no one is asked to decide it", "r")],
  unsatisfiableParty: [
    findings.unsatisfiableParty({ requirement: r, attribute: name.attribute, intake: name.form }),
  ],
  neverApplies: [findings.neverApplies(r, `${name.attribute} is more than 1,000`, ["m"])],
  setOnCase: [findings.setOnCase(r, [name.attribute])],
  partySetOnCase: [findings.partySetOnCase(r, name.attribute)],
  neverAppliesUnfilled: [
    findings.neverAppliesUnfilled({
      requirement: r,
      sentence: `${name.attribute} is more than 1,000`,
      attributes: [name.attribute],
      intake: name.form,
    }),
    findings.neverAppliesUnfilled({
      requirement: r,
      sentence: `${name.attribute} is more than 1,000 and ${name.field} is set`,
      attributes: [name.attribute, name.field],
      intake: name.form,
    }),
  ],
  mandatoryBypass: [
    findings.mandatoryBypass({ milestone: m, requirement: r, enforcement: "mandatory" }),
    findings.mandatoryBypass({ milestone: m, requirement: r, enforcement: "strict" }),
  ],
  opensAfterEnd: [findings.opensAfterEnd({ milestone: m, requirement: r })],
  noFinal: [findings.noFinal()],
  neverSatisfies: [findings.neverSatisfies(r.name, "r")],
  nonHumanJudgement: [findings.nonHumanJudgement(r.name, "r", "approval")],
  partyAttributeJudgement: [
    findings.partyAttributeJudgement(r.name, name.attribute, "r", "review"),
  ],
  partyAttributeNotParty: [findings.partyAttributeNotParty(r.name, name.attribute, "r")],
  partyAttributeVerifier: [
    findings.partyAttributeVerifier(r.name, name.attribute, "r", name.outcome),
  ],
  partyAttributeSatisfaction: [findings.partyAttributeSatisfaction(r.name, name.attribute, "r")],
  partyAttributeSignIn: [findings.partyAttributeSignIn(r.name, name.attribute, "r")],
  accessCodeNotParty: [findings.accessCodeNotParty(r.name, "r")],
  completedByAuthored: [findings.completedByAuthored(r.name, "r")],
  partyAttributeHeldCheck: [
    findings.partyAttributeHeldCheck(r.name, name.attribute, "r", name.check),
  ],
  partyAttributeEscalation: [findings.partyAttributeEscalation(r.name, name.attribute, "r")],
  partyAttributeFallback: [findings.partyAttributeFallback(r.name, name.attribute, "r")],
  duplicateDocumentRole: [findings.duplicateDocumentRole(r.name, name.other, "r")],
  sodSelfReference: [findings.sodSelfReference(r.name, "r")],
  sodUnordered: [findings.sodUnordered({ requirement: r, other: o })],
  sodSubmitter: [findings.sodSubmitter(r.name, "r")],
  sodUnverified: [findings.sodUnverified()],
  milestoneRequiresDiscretionary: [
    findings.milestoneRequiresDiscretionary({ milestone: m, requirement: r }),
  ],
  plannableNotDiscretionary: [findings.plannableNotDiscretionary(r.name, "r")],
  returnEmpty: [findings.returnEmpty(r.name, "r")],
  returnSelf: [findings.returnSelf(r.name, "r")],
  stageMembership: [findings.stageMembership(r.name, "r")],
  duplicateId: [findings.duplicateId("requirements", "r")],
  reservedId: [findings.reservedId(r.name, "r-condition-1-provide")],
  retiredId: [findings.retiredId({ id: "r", name: r.name }, "requirement", "Insurance review")],
  conditionMissing: [findings.conditionMissing(name.outcome, r.name, "r")],
  conditionUnused: [findings.conditionUnused(name.outcome, r.name, "r")],
  testTypeMismatch: [findings.testTypeMismatch(r.name, name.attribute, "text", "r")],
  ruleOverlap: [
    findings.ruleOverlap(name.other, 1, 2, false),
    findings.ruleOverlap(name.other, 1, 2, true),
  ],
  ruleUnreachable: [findings.ruleUnreachable(name.other, 3)],
  ruleGap: [
    findings.ruleGap(
      name.other,
      `${name.attribute} is from 25,000 (not included) to 50,000 (not included)`,
    ),
  ],
  factType: [
    findings.factType("deadline", r.name, name.attribute, "r"),
    findings.factType("deadline", r.name, name.attribute, "r", true),
    findings.factType("opens", r.name, name.attribute, "r"),
  ],
  deadlineTwice: [findings.deadlineTwice(r.name, "r")],
  reviewWithoutDeadline: [findings.reviewWithoutDeadline(r.name, "r")],
  reminderAfterDeadline: [findings.reminderAfterDeadline(r.name, "r")],
  outlineEmpty: [findings.outlineEmpty("Budget memo")],
  outlineDuplicateHeading: [findings.outlineDuplicateHeading("Budget memo", "Finding")],
  outlineUnknownFact: [findings.outlineUnknownFact("Budget memo", "colour")],
  outlineUnknownRequirement: [findings.outlineUnknownRequirement("Budget memo", "Site visit")],
  keyFactUnknown: [findings.keyFactUnknown("colour")],
  deadlineEmpty: [findings.deadlineEmpty(r.name, name.attribute, "r")],
  opensAfterDeadline: [findings.opensAfterDeadline(r.name, "r")],
  escalationWithoutDeadline: [findings.escalationWithoutDeadline(r.name, "r")],
  escalationUnderAll: [findings.escalationUnderAll(r.name, "r")],
  escalationToSame: [findings.escalationToSame(r.name, "r")],
  fallbackUnderAll: [findings.fallbackUnderAll(r.name, "r")],
  fallbackToSame: [findings.fallbackToSame(r.name, "r")],
  fallbackMissing: [findings.fallbackMissing(r.name, "r")],
  fallbackUnnamed: [
    findings.fallbackUnnamed({ requirement: r, role: "Legal", fewest: 2 }),
    findings.fallbackUnnamed({ requirement: r, fewest: 1 }),
  ],
  fewEligible: [
    findings.fewEligible({
      requirement: r,
      asOf: new Date("2026-10-22T12:00:00Z"),
      people: 1,
      role: "Legal",
      needed: 1,
      submitter: true,
      partners: [{ name: "Budget review", needed: 1 }],
    }),
  ],
  fallbackWithoutSeparation: [findings.fallbackWithoutSeparation(r.name, "r")],
  mandatoryHolds: [findings.mandatoryHolds(r.name, "r")],
  applicabilityExplained: [
    findings.applicabilityExplained(
      r.name,
      `${name.attribute} is at least 25,000`,
      [name.policy],
      "r",
    ),
    findings.applicabilityExplained(r.name, `${name.attribute} is at least 25,000`, [], "r"),
  ],
  checkDecidesJudgement: [findings.checkDecidesJudgement(onR, r.name, "review")],
  checkDecideMisplaced: [findings.checkDecideMisplaced(c, name.form)],
  checkCannotSatisfy: [findings.checkCannotSatisfy(onR, r.name)],
  checkUnknownInput: [findings.checkUnknownInput(onR, name.field, name.form)],
  checkNoInput: [findings.checkNoInput(onR)],
  checkThresholdRange: [findings.checkThresholdRange(onR, "threshold", "1.5")],
  checkThresholdMissing: [findings.checkThresholdMissing(onR)],
  checkExpectsUnknown: [findings.checkExpectsUnknown(onR, "a and b")],
  checkTooFewChoices: [findings.checkTooFewChoices(onR)],
  checkCompareType: [findings.checkCompareType(onR, "an amount", name.field, "text")],
  checkReturnReason: [findings.checkReturnReason(c, name.form)],
  checkNeverRuns: [findings.checkNeverRuns(c, name.form)],
  checkCapped: [findings.checkCapped(onR, "decide", "require")],
  checksUnavailable: [findings.checksUnavailable(c)],
  checkUnsupportedAnswer: [findings.checkUnsupportedAnswer(onR, "a score")],
  checkWeakensSeparation: [findings.checkWeakensSeparation(onR, o)],
  checkUnproven: [findings.checkUnproven(onR, 12, 60)],
  checkSettingRaised: [findings.checkSettingRaised(onR, "advise", "require", 40, 50)],
  checkReads: [findings.checkReads(onR, `${name.field}, quote, and the reviewer's reason`)],
} satisfies Record<keyof typeof findings, readonly Finding[]>;

const requirement = name.requirement;

export const refusalSamples = {
  ended: [refusals.ended("closed", at(1))],
  processArchived: [refusals.processArchived("Purchase request")],
  definitionArchived: [refusals.definitionArchived("form", "Purchase request")],
  namesArchived: [
    refusals.namesArchived("Purchase request", [
      { kind: "form", name: "Purchase request" },
      { kind: "policy", name: "Procurement policy" },
    ]),
  ],
  formInUse: [refusals.formInUse("Purchase request", ["Purchase request", "Travel request"])],
  formSkipsStep: [refusals.formSkipsStep("Purchase request", "Legal review never applies.")],
  policyInUse: [
    refusals.policyInUse("Procurement policy", [
      { process: "Purchase request", requirements: [requirement, "Legal review"] },
    ]),
  ],
  notEnded: [refusals.notEnded()],
  permission: [refusals.permission(name.actor, "close this case")],
  completedByOperation: [refusals.completedByOperation(requirement)],
  notHuman: [
    refusals.notHuman(name.actor, `decide ${requirement}`),
    refusals.notHuman(name.actor, `override the veto on ${requirement}`),
  ],
  notEligible: [
    refusals.notEligible(name.actor, `decide ${requirement}`),
    refusals.notEligible(name.actor, `add evidence toward ${requirement}`),
  ],
  noDecidingCheck: [refusals.noDecidingCheck(name.actor, requirement)],
  appNotNamed: [refusals.appNotNamed(name.actor, requirement)],
  separationOfDuties: [refusals.separationOfDuties(name.actor, name.other, requirement)],
  submitterBarred: [refusals.submitterBarred(name.actor, requirement)],
  noDelegation: [refusals.noDelegation(name.actor, name.other, requirement)],
  alreadyDecided: [refusals.alreadyDecided(name.actor, requirement)],
  unknownRequirement: [refusals.unknownRequirement()],
  typeNotNeeded: [
    refusals.typeNotNeeded(requirement, "Budget"),
    refusals.typeNotNeeded(requirement, undefined),
  ],
  removedRequirement: [refusals.removedRequirement(requirement, at(1))],
  notOpen: [refusals.notOpen(requirement, "decided", "satisfied")],
  evidenceTargetClosed: [refusals.evidenceTargetClosed(requirement, "withdrawn")],
  blocked: [
    refusals.blocked(requirement, "decided", [name.other, `the ${name.milestone} milestone`]),
    refusals.blocked(requirement, "removed", [`the ${name.milestone} milestone`]),
  ],
  unknownOutcome: [refusals.unknownOutcome(requirement, "Maybe", [name.outcome, "Return"])],
  rationaleRequired: [refusals.rationaleRequired(name.outcome, requirement)],
  conditionRequired: [refusals.conditionRequired(name.outcome, requirement)],
  conditionUnexpected: [refusals.conditionUnexpected(name.outcome, requirement)],
  conditionBlocksMissing: [refusals.conditionBlocksMissing(name.milestone, name.field)],
  reasonRequired: [refusals.reasonRequired("waive", requirement)],
  evidenceReplaced: [refusals.evidenceReplaced(requirement)],
  evidenceUnknown: [refusals.evidenceUnknown(requirement)],
  evidenceMissing: [refusals.evidenceMissing(requirement, name.outcome, ["The quote is missing."])],
  submitNotAsked: [refusals.submitNotAsked(name.project)],
  evidenceAlreadyAdded: [
    refusals.evidenceAlreadyAdded("The quote", requirement),
    refusals.evidenceAlreadyAdded(name.other),
  ],
  evidenceFull: [refusals.evidenceFull(1000)],
  noPolicyVersion: [refusals.noPolicyVersion(name.policy, requirement, "reconfirmed")],
  unknownDecision: [refusals.unknownDecision()],
  reconfirmNotNeeded: [refusals.reconfirmNotNeeded(requirement)],
  decisionSuperseded: [refusals.decisionSuperseded(requirement)],
  waiveBlocked: [refusals.waiveBlocked(requirement, [name.other])],
  mandatory: [
    refusals.mandatory(requirement, "mandatory", "removed"),
    refusals.mandatory(requirement, "strict", "waived"),
  ],
  vetoed: [refusals.vetoed(requirement)],
  notVetoed: [refusals.notVetoed(requirement)],
  claimShared: [refusals.claimShared(requirement)],
  alreadyAssigned: [refusals.alreadyAssigned(requirement, [name.actor])],
  notClaimed: [refusals.notClaimed(name.actor, requirement)],
  onlyYou: [refusals.onlyYou(name.actor, requirement)],
  asideNotAsked: [refusals.asideNotAsked(name.actor, requirement)],
  asideTooFew: [refusals.asideTooFew(name.actor, requirement)],
  alreadyPresent: [refusals.alreadyPresent(requirement)],
  requirementUnnamed: [refusals.requirementUnnamed()],
  notDiscretionary: [refusals.notDiscretionary(name.requirement)],
  invalidRequirement: [refusals.invalidRequirement([`${requirement} waits for itself.`])],
  reassignNotEligible: [refusals.reassignNotEligible(name.actor, requirement)],
  reassignBarred: [refusals.reassignBarred(name.actor, requirement, name.other)],
  reassignSubmitter: [refusals.reassignSubmitter(name.actor, requirement)],
  reassignNoOne: [refusals.reassignNoOne(requirement)],
  reassignAll: [refusals.reassignAll(requirement)],
  reassignNotAllowed: [refusals.reassignNotAllowed(name.actor, requirement)],
  remindNoOne: [refusals.remindNoOne(requirement)],
  remindOnlyYou: [refusals.remindOnlyYou(requirement)],
  remindUnreached: [refusals.remindUnreached(requirement, name.actor)],
  remindTooSoon: [refusals.remindTooSoon(requirement)],
  remindNotAllowed: [refusals.remindNotAllowed(name.actor, requirement)],
  closeBlocked: [
    refusals.closeBlocked([requirement], []),
    refusals.closeBlocked([requirement, name.other], []),
    refusals.closeBlocked([], [name.other]),
    refusals.closeBlocked([requirement], [name.other, name.field]),
  ],
  unknownAttribute: [refusals.unknownAttribute(name.attribute)],
  recordAttribute: [refusals.recordAttribute(name.attribute)],
  versionNotReady: [refusals.versionNotReady()],
  documentArchived: [refusals.documentArchived()],
  notNewer: [refusals.notNewer(3)],
  attributeInUse: [
    refusals.attributeInUse(
      name.attribute,
      [{ process: name.project, parts: [requirement, name.other] }],
      [name.policy],
    ),
    refusals.attributeInUse(name.attribute, [], [name.policy], 2),
    refusals.attributeInUse(name.attribute, [], [], 1),
  ],
  defaultSkipsStep: [
    refusals.defaultSkipsStep(name.attribute, [
      { process: name.project, finding: `${requirement} never applies.` },
    ]),
    refusals.defaultSkipsStep(
      name.attribute,
      [
        { process: name.project, finding: `${requirement} never applies.` },
        { process: name.other, finding: `${name.other} never applies.` },
      ],
      2,
    ),
    refusals.defaultSkipsStep(name.attribute, [], 1),
  ],
  projectArchived: [refusals.projectArchived(name.project)],
  projectHasOpenCases: [
    refusals.projectHasOpenCases(name.project, 1),
    refusals.projectHasOpenCases(name.project, 3),
  ],
  checkHeld: [refusals.checkHeld(1), refusals.checkHeld(2)],
  checkStale: [refusals.checkStale()],
  intakeCheckRequired: [refusals.intakeCheckRequired()],
} satisfies Record<keyof typeof refusals, readonly Refusal[]>;
