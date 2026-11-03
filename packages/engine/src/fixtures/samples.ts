import type { Finding, Refusal } from "@ofrecord/schemas";
import type { StoredRun } from "../check-sentences.ts";
import * as checkSentences from "../check-sentences.ts";
import * as definitionChangeSentences from "../definition-changes.ts";
import { findings } from "../findings.ts";
import * as notices from "../notices.ts";
import { refusals } from "../refusals.ts";
import { purchaseRequest, references, withRequirement } from "./purchase-request.ts";
import { at } from "./state.ts";
import { name } from "./writing.ts";

/** A module's exports that write a sentence, or several, each with the sentences a sample of it writes. */
type Sentences<M> = {
  [K in keyof M as M[K] extends (...a: never[]) => string | readonly string[] | null
    ? K
    : never]: readonly (string | null)[];
};

/**
 * A sample of every finding and refusal the engine writes, by its factory, each factory's every
 * form, and of every sentence function notices.ts, check-sentences.ts, and definition-changes.ts
 * export: the compiler refuses a factory or a function with no sample, and samples.test.ts an empty
 * list. writing.test.ts checks each by the writing rules. findings.test.ts and refusals.test.ts pin
 * each factory's code, level and ids; each sentence module's own test pins what it says. A label,
 * which has no full stop, is sampled inside a sentence, as a name is read. An object's members are
 * not seen by the compiler, so the ones no module test checks are sampled by hand below.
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
  concernsUnseen: [refusals.concernsUnseen(1), refusals.concernsUnseen(3)],
  checksRunning: [refusals.checksRunning()],
  intakeCheckRequired: [refusals.intakeCheckRequired()],
} satisfies Record<keyof typeof refusals, readonly Refusal[]>;

const n = 12;

/**
 * The members of notices.ts's objects that no module test checks by the rules, sampled by hand:
 * the compiler sees no object member, so one added later is sampled here or in its module's test.
 * Labels (a button, a title, a field's label) and lines that end in a URL, such as
 * noticeFooter.settings, are left out on purpose, since neither is a sentence with a full stop; a
 * label is sampled here only where a sentence names it.
 */
const memberSamples = {
  deliveryFailure: [notices.deliveryFailure.acknowledge],
  linkPreview: [
    notices.linkPreview.stages(["Review"]),
    notices.linkPreview.stages(["Review", "Decision"]),
    notices.linkPreview.ended("approved"),
    notices.linkPreview.summary(name.project, n, ["In Review.", null]),
    notices.linkPreview.connect("slack"),
    notices.linkPreview.asOf(at(1)),
    notices.linkPreview.offer(n),
    `${notices.linkPreview.show} and ${notices.linkPreview.notNow} are offered.`,
    notices.linkPreview.shown(n),
    notices.linkPreview.notShown(n),
    notices.linkPreview.unavailable,
  ],
  approvalCard: [
    notices.approvalCard.failed,
    notices.approvalCard.elsewhere([name.outcome, "Reject"]),
    notices.approvalCard.signIn,
    notices.approvalCard.needsFile,
    notices.approvalCard.held,
    notices.approvalCard.openToDecide,
    notices.approvalCard.moreConditions(1),
    notices.approvalCard.moreConditions(3),
    notices.approvalCard.changed,
    notices.approvalCard.noLongerNeeded,
    notices.approvalCard.connect,
    notices.approvalCard.connectLink,
    notices.approvalCard.notConnected("teams"),
    notices.approvalCard.connected("slack", name.actor),
    notices.approvalCard.notRecorded(name.outcome, `${name.actor} chose Reject.`),
    notices.approvalCard.disconnected("teams"),
    `${notices.approvalCard.connectTitle("slack")} is offered.`,
  ],
  cantDo: [
    notices.cantDo.offer([name.actor]),
    notices.cantDo.told([name.actor]),
    notices.cantDo.told([name.actor, name.other]),
    notices.cantDo.reasonMissing,
    notices.cantDo.tooMany,
    notices.cantDo.acknowledge,
  ],
  stepAside: [
    notices.stepAside.offer([name.actor], "approval"),
    notices.stepAside.done([name.actor]),
    notices.stepAside.done([name.actor, name.other]),
    notices.stepAside.lead(name.actor, name.requirement),
    `${notices.stepAside.button} is offered.`,
  ],
  noticeFooter: [
    ...["assigned", "mentioned", "commented", "view_matched", "digest", "no_one_able"].map(
      (kind) =>
        notices.noticeFooter.why(kind, { requirement: name.requirement, caseNumber: n }) ?? null,
    ),
    notices.noticeFooter.noReply,
    notices.noticeFooter.stopped,
    `${notices.noticeFooter.stop} is offered.`,
  ],
  accessCode: [
    notices.accessCode.notice(name.project, name.actor),
    notices.accessCode.notice(name.project, null),
    notices.accessCode.ask(name.project, true),
    notices.accessCode.ask(name.project, false),
    notices.accessCode.unset(name.project),
    notices.accessCode.wrong(1),
    notices.accessCode.wrong(3),
    notices.accessCode.wait,
    notices.accessCode.locked(name.project),
    notices.accessCode.share(name.actor),
    notices.accessCode.lockedSentence(name.actor),
    `${notices.accessCode.neededTitle(name.actor)} was added.`,
    `${notices.accessCode.lockedTitle(name.actor)} was added.`,
    notices.accessCode.held(name.actor),
    notices.accessCode.heldAgain(name.actor),
    notices.accessCode.needed(name.actor),
    notices.accessCode.neededSentence(name.actor),
    notices.accessCode.setSentence,
    notices.accessCode.waiting(name.actor),
  ],
};

export const noticeSamples = {
  ...memberSamples,
  caseLabel: [`${notices.caseLabel(n)} was added.`],
  caseLine: [`${notices.caseLine(name.project, n)} was added.`],
  caseSubject: [`${notices.caseSubject(name.project, n)} was added.`],
  memberSubject: [
    `${notices.memberSubject({ ask: "approval", title: null, processName: name.project, caseNumber: n })} was sent.`,
    `${notices.memberSubject({ ask: "returned", title: null, processName: name.project, caseNumber: n, fact: "11,240.00 USD" })} was sent.`,
  ],
  caseStarted: [notices.caseStarted(name.project, n, `Started by ${name.actor} on 1 June 2026.`)],
  earlierComments: [notices.earlierComments(1), notices.earlierComments(1204)],
  stillNeeded: [notices.stillNeeded(["Quote", "Justification"])],
  meetingInvitation: [
    notices.meetingInvitation(name.actor, "Risk review", "16 October 2026, 2:00 pm EDT", n),
  ],
  asOfBeforeStart: [notices.asOfBeforeStart(at(1)), notices.asOfBeforeStart(at(1), 4)],
  noticeLead: [
    ...notices.noticeLead("assigned", { requirement: name.requirement, caseNumber: n }),
    ...notices.noticeLead("returned", {
      requirement: name.requirement,
      caseNumber: n,
      returned: { byName: name.actor, fromName: name.other, rationale: "Get a second quote" },
    }),
  ],
  noticeAction: [
    `${notices.noticeAction("approval")} is offered.`,
    `${notices.noticeAction("review", 1, { types: ["Single audit reporting package"] })} is offered.`,
  ],
  // A condition's part named by the step it was set on, in the lead it is the subject of.
  stepSubject: [
    ...notices.noticeLead("assigned", {
      requirement: notices.stepSubject(
        "legal-condition-1-provide",
        "Send the agreement.",
        () => name.requirement,
      ),
      caseNumber: n,
    }),
    `${notices.stepSubject("legal-condition-1-verify", "Confirm it.", () => undefined)} is open.`,
  ],
  // A list's title, read with what it lists.
  noticeConcerns: [`${notices.noticeConcerns(2)} Vendor on quote and Quoted amount.`],
  addThenDecide: [notices.addThenDecide(["Quote"], name.outcome)],
  inboxReason: [
    notices.inboxReason("assigned", { requirement: name.requirement }),
    notices.inboxReason("no_one_able", {
      requirement: name.requirement,
      what: `No one holds the ${name.role} role.`,
    }),
  ],
  yearNotStarted: [notices.yearNotStarted(name.project, at(1))],
  watchStopped: [notices.watchStopped(name.project)],
  slugLacked: [notices.slugLacked(name.project, "party")],
  caseStateChange: [
    `${notices.caseStateChange({ kind: "ended", state: "approved" })} in ${name.project}.`,
  ],
  conditionsMet: [notices.conditionsMet(2, true), notices.conditionsMet(3, false)],
} satisfies Sentences<typeof notices> & typeof memberSamples;

const stored = (patch: Partial<StoredRun> = {}): StoredRun => ({
  name: name.check,
  settingInForce: "advise",
  result: "concern",
  unavailableReason: null,
  confidence: 0.9,
  steering: false,
  cut: false,
  document: "Quote",
  ...patch,
});
const compared = { parsed: "1,200.00", expected: "1,250.00 USD", label: name.field };
const away = (settingInForce: StoredRun["settingInForce"]) =>
  stored({ result: "unavailable", unavailableReason: "model_error", settingInForce });
/** A run of each result, each reason it could not run, and each way past it. */
export const runSamples: StoredRun[] = [
  stored(),
  stored({ advice: "Add the signed quote." }),
  stored({ steering: true, cut: true }),
  stored({ steering: true, document: undefined }),
  stored({ compared: { ...compared, outcome: false } }),
  stored({ compared: { ...compared, parsed: null, outcome: null } }),
  stored({ result: "clear" }),
  stored({ result: "unsure" }),
  stored({ result: "concern", confidence: null }),
  stored({ result: "unavailable", unavailableReason: "no_text" }),
  away("advise"),
  away("require"),
  stored({ result: "unavailable", unavailableReason: "configuration_error" }),
  stored({
    result: "unavailable",
    unavailableReason: "configuration_error",
    settingInForce: "require",
  }),
  stored({ override: { person: name.actor, reasonKind: "other", reason: "Trades as Acme." } }),
  stored({
    result: "unavailable",
    unavailableReason: "timeout",
    settingInForce: "require",
    override: { person: name.actor, reasonKind: "fix_later", reason: null },
  }),
];

export const checkSentenceSamples = {
  requesterSentence: runSamples.map(checkSentences.requesterSentence),
  takenSentence: [checkSentences.takenSentence(name.field, "Quote")],
  offerSentence: [checkSentences.offerSentence("Quote", "1,050.00 USD")],
  heldSentence: runSamples.map(checkSentences.heldSentence),
  heldPrompt: runSamples.map(checkSentences.heldPrompt),
  overrideConfirmation: [
    checkSentences.overrideConfirmation([
      { name: name.check, reasonKind: "check_wrong" },
      { name: name.check, reasonKind: "other", reason: "Trades as Acme." },
    ]),
  ],
  overrideSentence: runSamples.flatMap(checkSentences.overrideSentence),
  reviewerSentences: runSamples.flatMap(checkSentences.reviewerSentences),
  trackRecordSentence: [
    checkSentences.trackRecordSentence({ hits: 0, scored: 0 }),
    checkSentences.trackRecordSentence({ hits: 4, scored: 5 }),
  ],
  provingSentence: [checkSentences.provingSentence(60)],
  requesterSummary: [
    checkSentences.requesterSummary(runSamples),
    checkSentences.requesterSummary(runSamples.slice(0, 1)),
    checkSentences.requesterSummary([]),
  ],
  checkedFor: [checkSentences.checkedFor([name.check, name.check])],
  checkDecidedSentence: [1, 2].map((count) =>
    checkSentences.checkDecidedSentence({
      requirement: name.requirement,
      outcome: name.outcome,
      checks: Array.from({ length: count }, () => ({ name: name.check, confidence: 0.9 })),
    }),
  ),
  checkDecideNote: [
    { ran: false, sampled: false },
    { ran: true, sampled: false },
    { ran: true, sampled: true },
  ].map(checkSentences.checkDecideNote),
  // askStanding answers a standing, which the sentences above say in words.
} satisfies Omit<Sentences<typeof checkSentences>, "askStanding">;

export const definitionChangeSamples = {
  restoredSentence: [definitionChangeSentences.restoredSentence(2)],
  definitionChanges: definitionChangeSentences.definitionChanges(
    purchaseRequest,
    withRequirement("budget", { name: name.other, deadlineHours: 48 }),
    references,
  ),
} satisfies Sentences<typeof definitionChangeSentences>;
