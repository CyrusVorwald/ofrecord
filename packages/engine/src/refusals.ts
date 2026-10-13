import type { Enforcement, Refusal, RequirementStatus } from "@ofrecord/schemas";
import { capitalize, count, formatDate, joinNames, lower, theMilestone } from "./text.ts";

/** Every reason a command is refused, as a sentence a non-technical admin understands (docs/case-model.md, Commands). */
export const refusals = {
  /** A submit that `require` Checks hold (A; docs/assisted-submission.md, Holding a submission). */
  checkHeld: (n: number): Refusal => ({
    code: "check-held",
    message: `This cannot be submitted yet. ${count(n, "check")} ${n === 1 ? "needs" : "need"} a fix or a reason.`,
  }),
  checkStale: (): Refusal => ({
    code: "check-stale",
    message: "This changed after it was checked. Check it again.",
  }),
  /** The single audit watch starting cases of a Process past whose intake Checks only a person submits (2). */
  intakeCheckRequired: (): Refusal => ({
    code: "intake-check-required",
    message:
      "Only a person can start a case of this process, since its intake form has a check set to require.",
  }),
  ended: (state: string, at: Date): Refusal => ({
    code: "case-ended",
    message: `This case ended on ${formatDate(at)} as ${state}.`,
  }),
  notEnded: (): Refusal => ({
    code: "not-ended",
    message: "This case has not ended, so it cannot be reopened.",
  }),
  permission: (actor: string, verb: string): Refusal => ({
    code: "not-permitted",
    message: `${actor} does not have permission to ${verb}.`,
  }),
  /** `act` as `permission` takes its verb: "decide Legal review", "override the veto on Legal review". */
  notHuman: (actor: string, act: string): Refusal => ({
    code: "not-a-person",
    message: `${actor} is not a person, so it cannot ${act}.`,
  }),
  noDecidingCheck: (actor: string, requirement: string): Refusal => ({
    code: "not-eligible",
    message: `${actor} cannot decide ${requirement} because no check on it is set to decide.`,
  }),
  /** `act` as `permission` takes its verb: "decide Budget review", "add evidence toward Budget review". */
  notEligible: (actor: string, act: string): Refusal => ({
    code: "not-eligible",
    message: `${actor} may not ${act} because they are not among the people asked.`,
  }),
  /** On behalf of another Actor (2): no delegation from them in force for the Requirement's kind. */
  noDelegation: (actor: string, from: string, requirement: string): Refusal => ({
    code: "no-delegation",
    message: `${actor} holds no delegation from ${from} for ${requirement}.`,
  }),
  /** Under `atLeast` and `all`, a person holds one place, for themselves or for another (2). */
  alreadyDecided: (actor: string, requirement: string): Refusal => ({
    code: "already-decided",
    message: `${actor} has already decided ${requirement}.`,
  }),
  /** `act` is what they may not do to it: "decide", "waive", "remove", "override the veto on". */
  separationOfDuties: (
    actor: string,
    other: string,
    requirement: string,
    pronoun = "they",
    act = "decide",
  ): Refusal => ({
    code: "separation-of-duties",
    message: `${actor} cannot ${act} ${requirement} because ${pronoun} decided ${other}.`,
  }),
  /** `distinctFromSubmitter`: the person who submitted the case does not decide it. */
  submitterBarred: (
    actor: string,
    requirement: string,
    pronoun = "they",
    act = "decide",
  ): Refusal => ({
    code: "separation-of-duties",
    message: `${actor} cannot ${act} ${requirement} because ${pronoun} submitted the case.`,
  }),
  unknownRequirement: (): Refusal => ({
    code: "unknown-requirement",
    message: "That requirement is not on this case.",
  }),
  /** "Quote and justification asks for no budget.", with no article to guess for "NDA". */
  typeNotNeeded: (requirement: string, type: string | undefined): Refusal => ({
    code: "type-not-needed",
    message: `${requirement} asks for no ${type ? lower(type) : "document of that kind"}.`,
  }),
  removedRequirement: (requirement: string, at: Date): Refusal => ({
    code: "requirement-removed",
    message: `${requirement} was removed from this case on ${formatDate(at)}.`,
  }),
  notOpen: (requirement: string, verb: string, status: string): Refusal => ({
    code: "not-open",
    message: `${requirement} cannot be ${verb} because it ${status}.`,
  }),
  evidenceTargetClosed: (requirement: string, status: string): Refusal => ({
    code: "evidence-target-closed",
    message: `Evidence cannot be added toward ${requirement} because it ${status}.`,
  }),
  blocked: (requirement: string, verb: string, waitsFor: string[]): Refusal => ({
    code: "blocked",
    message: `${requirement} cannot be ${verb} yet because it waits for ${joinNames(waitsFor)}.`,
  }),
  unknownOutcome: (requirement: string, outcome: string, outcomes: string[]): Refusal => ({
    code: "unknown-outcome",
    message: `${outcome} is not an outcome of ${requirement}. The outcomes are ${joinNames(outcomes)}.`,
  }),
  rationaleRequired: (outcome: string, requirement: string): Refusal => ({
    code: "rationale-required",
    message: `${outcome} on ${requirement} needs a reason.`,
  }),
  /** An Outcome that satisfies with a condition takes the Condition's text, as a reason is required (2). */
  conditionRequired: (outcome: string, requirement: string): Refusal => ({
    code: "condition-required",
    message: `${outcome} on ${requirement} needs a condition.`,
  }),
  /** A Condition's text with an Outcome that sets none (2). */
  conditionUnexpected: (outcome: string, requirement: string): Refusal => ({
    code: "condition-unexpected",
    message: `${outcome} on ${requirement} takes no condition.`,
  }),
  /** A migration would drop a Milestone an open Condition blocks (2). */
  conditionBlocksMissing: (milestone: string, condition: string): Refusal => ({
    code: "condition-blocks-missing",
    message: `${capitalize(theMilestone(milestone))} is gone from the new version, and the condition ${condition} still blocks it.`,
  }),
  reasonRequired: (verb: string, requirement: string): Refusal => ({
    code: "reason-required",
    message: `A reason is required to ${verb} ${requirement}.`,
  }),
  evidenceReplaced: (requirement: string): Refusal => ({
    code: "evidence-replaced",
    message: `The evidence cited for ${requirement} has been replaced. Cite the current version.`,
  }),
  evidenceUnknown: (requirement: string): Refusal => ({
    code: "evidence-unknown",
    message: `The evidence cited for ${requirement} is not on this case.`,
  }),
  evidenceMissing: (requirement: string, outcome: string, missing: string[]): Refusal => ({
    code: "evidence-missing",
    message: `${requirement} is not ready for ${outcome}. ${missing.join(" ")}`,
  }),
  /** "The quote is already added to Budget review.", or "... to this case." toward none. */
  evidenceAlreadyAdded: (item: string, requirement?: string): Refusal => ({
    code: "evidence-already-added",
    message: `${item} is already added to ${requirement ?? "this case"}.`,
  }),
  noPolicyVersion: (policy: string, requirement: string, verb: string): Refusal => ({
    code: "no-policy-version",
    message: `No version of ${policy} is in force today, so ${requirement} cannot be ${verb} yet.`,
  }),
  unknownDecision: (): Refusal => ({
    code: "unknown-decision",
    message: "There is no such decision on this case.",
  }),
  reconfirmNotNeeded: (requirement: string): Refusal => ({
    code: "reconfirm-not-needed",
    message: `That decision on ${requirement} does not need to be reconfirmed.`,
  }),
  decisionSuperseded: (requirement: string): Refusal => ({
    code: "decision-superseded",
    message: `That decision on ${requirement} has been superseded and cannot be reconfirmed.`,
  }),
  waiveBlocked: (requirement: string, waitsFor: string[]): Refusal => ({
    code: "waive-blocked",
    message: `${requirement} cannot be waived while it waits for ${joinNames(waitsFor)}.`,
  }),
  mandatory: (requirement: string, enforcement: Enforcement, verb: string): Refusal => ({
    code: "mandatory",
    message: `${requirement} is ${enforcement} and cannot be ${verb}.`,
  }),
  vetoed: (requirement: string): Refusal => ({
    code: "vetoed",
    message: `${requirement} was vetoed. Override the veto or reopen the requirement first.`,
  }),
  notVetoed: (requirement: string): Refusal => ({
    code: "not-vetoed",
    message: `${requirement} has no veto to override.`,
  }),
  claimShared: (requirement: string): Refusal => ({
    code: "claim-shared",
    message: `${requirement} cannot be taken because it needs more than one person's decision.`,
  }),
  alreadyAssigned: (requirement: string, actors: string[]): Refusal => ({
    code: "already-assigned",
    message: `${requirement} is already waiting on ${joinNames(actors)}.`,
  }),
  notClaimed: (actor: string, requirement: string): Refusal => ({
    code: "not-claimed",
    message: `${actor} did not take ${requirement}, so there is nothing to release.`,
  }),
  alreadyPresent: (requirement: string): Refusal => ({
    code: "already-present",
    message: `${requirement} is already on this case.`,
  }),
  requirementUnnamed: (): Refusal => ({
    code: "requirement-unnamed",
    message: "Name the requirement to add.",
  }),
  notDiscretionary: (id: string): Refusal => ({
    code: "not-discretionary",
    message: `${id} is not a requirement this process adds when needed.`,
  }),
  invalidRequirement: (messages: string[]): Refusal => ({
    code: "invalid-requirement",
    message: messages.join(" "),
  }),
  reassignNotEligible: (actor: string, requirement: string): Refusal => ({
    code: "reassign-not-eligible",
    message: `${actor} is not among the people asked on ${requirement}.`,
  }),
  /** Separation of duties bars whom a reassignment names, so no one is asked who would be refused. */
  reassignBarred: (actor: string, requirement: string, other: string): Refusal => ({
    code: "reassign-barred",
    message: `${actor} cannot be asked on ${requirement} because they decided ${other}.`,
  }),
  /** Nor is the person who submitted the case asked on a Requirement `distinctFromSubmitter` keeps from them. */
  reassignSubmitter: (actor: string, requirement: string): Refusal => ({
    code: "reassign-barred",
    message: `${actor} cannot be asked on ${requirement} because they submitted the case.`,
  }),
  reassignNoOne: (requirement: string): Refusal => ({
    code: "reassign-no-one",
    message: `Name at least one person to reassign ${requirement} to.`,
  }),
  reassignAll: (requirement: string): Refusal => ({
    code: "reassign-all",
    message: `${requirement} cannot be reassigned because everyone named must decide it.`,
  }),
  reassignNotAllowed: (actor: string, requirement: string): Refusal => ({
    code: "reassign-not-allowed",
    message: `${actor} cannot reassign ${requirement}. Only someone who manages assignments can.`,
  }),
  /** What still open holds `close-case`: Requirements added by command, and Conditions blocking closure, by their text (2). */
  closeBlocked: (requirements: string[], conditions: string[]): Refusal => ({
    code: "close-blocked",
    message: [
      requirements.length &&
        `${joinNames(requirements)} ${requirements.length === 1 ? "was" : "were"} added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
      conditions.length &&
        `The ${conditions.length === 1 ? "condition" : "conditions"} ${joinNames(conditions)} must be met before the case can be closed.`,
    ]
      .filter(Boolean)
      .join(" "),
  }),
  unknownAttribute: (attribute: string): Refusal => ({
    code: "unknown-attribute",
    message: `There is no attribute ${attribute} on this case.`,
  }),
  /**
   * "Purchase request uses Amount in Legal review. The form Purchase request sets Amount. Remove it
   * there to archive Amount."
   */
  attributeInUse: (
    attribute: string,
    processes: { process: string; requirements: string[] }[],
    forms: string[],
  ): Refusal => ({
    code: "attribute-in-use",
    message: [
      ...processes.map((p) => `${p.process} uses ${attribute} in ${joinNames(p.requirements)}.`),
      ...forms.map((form) => `The form ${form} sets ${attribute}.`),
      `Remove it there to archive ${attribute}.`,
    ].join(" "),
  }),
  recordAttribute: (attribute: string): Refusal => ({
    code: "record-attribute",
    message: `${attribute} belongs to the record; change it on the record.`,
  }),
  versionNotReady: (): Refusal => ({
    code: "version-not-ready",
    message: "Only a ready version can be added as evidence.",
  }),
  documentArchived: (): Refusal => ({
    code: "document-archived",
    message: "An archived document cannot be added as evidence.",
  }),
  notNewer: (version: number): Refusal => ({
    code: "not-newer",
    message: `This case already runs under version ${version} or later.`,
  }),
  projectArchived: (project: string): Refusal => ({
    code: "project-archived",
    message: `${project} is archived, so its cases can be read but nothing starts or changes in it.`,
  }),
  projectHasOpenCases: (project: string, open: number): Refusal => ({
    code: "project-has-open-cases",
    message: `${project} has ${open} open ${open === 1 ? "case. Close it" : "cases. Close them"} before archiving it.`,
  }),
};

/** What a 409 on a command says: the client sent a version of the case that is no longer current. */
export const caseChanged = "The case changed since you last saw it.";

/** An intake answer that differs from the record the case would read in its place, at its field. */
export const intakeDiffers = (attribute: string): string =>
  `This differs from the record's ${attribute}.`;

/** How a status reads inside a refusal: "Budget review cannot be waived because it has been waived." */
export const statusPhrase: Record<RequirementStatus, string> = {
  not_applicable: "does not apply to this case",
  blocked: "has not been decided yet",
  open: "is still open",
  satisfied: "is already satisfied",
  waived: "has been waived",
  vetoed: "has been vetoed",
  needs_reconfirmation: "needs to be reconfirmed",
  withdrawn: "no longer applies",
  ended: "ended with the case",
};
