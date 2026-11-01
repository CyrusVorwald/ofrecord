import type { Enforcement, Refusal, RefusalCode, RequirementStatus } from "@ofrecord/schemas";
import {
  capitalize,
  count,
  formatDate,
  joinNames,
  lower,
  theMilestone,
  WHEN_NEEDED,
} from "./text.ts";

/** A refusal with its code and the sentence a person reads. */
const refusal = (code: RefusalCode, message: string): Refusal => ({ code, message });

/** Every reason a command is refused, as a sentence a non-technical admin understands (docs/case-model.md, Commands). */
export const refusals = {
  /**
   * A decision that completes a step while the checks found a concern its caller was not shown
   * (clarity critique, decider): it is shown them, and decides again.
   */
  concernsUnseen: (n: number) =>
    refusal(
      "concerns-unseen",
      `The checks found ${count(n, "concern")} on this case you have not seen. Look at ${n === 1 ? "it" : "them"}, then decide.`,
    ),
  /** The same while a check on the case's files is still running, so a concern may yet arrive. */
  checksRunning: () =>
    refusal(
      "checks-running",
      "A check on this case is still running. Decide once it has finished.",
    ),
  /** A submit that `require` Checks hold (A; docs/assisted-submission.md, Holding a submission). */
  checkHeld: (n: number) =>
    refusal(
      "check-held",
      `This cannot be submitted yet. ${count(n, "check")} ${n === 1 ? "needs" : "need"} a fix or a reason.`,
    ),
  checkStale: () => refusal("check-stale", "This changed after it was checked. Check it again."),
  /** The single audit watch starting cases of a Process past whose intake Checks only a person submits (2). */
  intakeCheckRequired: () =>
    refusal(
      "intake-check-required",
      "Only a person can start a case of this process, since its intake form has a check set to require.",
    ),
  /** The day it ended in `timeZone`, the case calendar's, else UTC (wave 7, CMP-3). */
  ended: (state: string, at: Date, timeZone?: string) =>
    refusal("case-ended", `This case ended on ${formatDate(at, timeZone)} as ${state}.`),
  notEnded: () => refusal("not-ended", "This case has not ended, so it cannot be reopened."),
  permission: (actor: string, verb: string) =>
    refusal("not-permitted", `${capitalize(actor)} does not have permission to ${verb}.`),
  /**
   * A task only an operation completes, as setting an access code completes its own (wave 7):
   * no one decides, waives, or removes it but the System.
   */
  completedByOperation: (requirement: string) =>
    refusal("completed-by-operation", `${requirement} is done by setting the access code.`),
  /** `act` as `permission` takes its verb: "decide Legal review", "override the veto on Legal review". */
  notHuman: (actor: string, act: string) =>
    refusal("not-a-person", `${capitalize(actor)} is not a person, so it cannot ${act}.`),
  noDecidingCheck: (actor: string, requirement: string) =>
    refusal(
      "not-eligible",
      `${capitalize(actor)} cannot decide ${requirement} because no check on it is set to decide.`,
    ),
  /** An App decides only a Requirement whose assignment names it (ADR 0014, section 1). */
  appNotNamed: (actor: string, requirement: string) =>
    refusal(
      "not-eligible",
      `${capitalize(actor)} cannot decide ${requirement} because the process does not name it there. It can add evidence.`,
    ),
  /** `act` as `permission` takes its verb: "decide Budget review", "add evidence toward Budget review". */
  notEligible: (actor: string, act: string) =>
    refusal(
      "not-eligible",
      `${capitalize(actor)} may not ${act} because they are not among the people asked.`,
    ),
  /** On behalf of another Actor (2): no delegation from them in force for the Requirement's kind. */
  noDelegation: (actor: string, from: string, requirement: string) =>
    refusal(
      "no-delegation",
      `${capitalize(actor)} holds no delegation from ${from} for ${requirement}.`,
    ),
  /** Under `atLeast` and `all`, a person holds one place, for themselves or for another (2). */
  alreadyDecided: (actor: string, requirement: string) =>
    refusal("already-decided", `${capitalize(actor)} has already decided ${requirement}.`),
  /** `act` is what they may not do to it: "decide", "waive", "remove", "override the veto on". */
  separationOfDuties: (
    actor: string,
    other: string,
    requirement: string,
    pronoun = "they",
    act = "decide",
  ) =>
    refusal(
      "separation-of-duties",
      `${capitalize(actor)} cannot ${act} ${requirement} because ${pronoun} decided ${other}.`,
    ),
  /** `distinctFromSubmitter`: the person who submitted the case does not decide it. */
  submitterBarred: (actor: string, requirement: string, pronoun = "they", act = "decide") =>
    refusal(
      "separation-of-duties",
      `${capitalize(actor)} cannot ${act} ${requirement} because ${pronoun} submitted the case.`,
    ),
  unknownRequirement: () => refusal("unknown-requirement", "That step is not on this case."),
  /** "Quote asks for no budget.", with no article to guess for "NDA". */
  typeNotNeeded: (requirement: string, type: string | undefined) =>
    refusal(
      "type-not-needed",
      `${requirement} asks for no ${type ? lower(type) : "document of that kind"}.`,
    ),
  removedRequirement: (requirement: string, at: Date, timeZone?: string) =>
    refusal(
      "requirement-removed",
      `${requirement} was removed from this case on ${formatDate(at, timeZone)}.`,
    ),
  notOpen: (requirement: string, verb: string, status: RequirementStatus) =>
    refusal("not-open", `${requirement} cannot be ${verb} because it ${statusPhrase[status]}.`),
  evidenceTargetClosed: (requirement: string, status: RequirementStatus) =>
    refusal(
      "evidence-target-closed",
      `Evidence cannot be added toward ${requirement} because it ${statusPhrase[status]}.`,
    ),
  blocked: (requirement: string, verb: string, waitsFor: string[]) =>
    refusal(
      "blocked",
      `${requirement} cannot be ${verb} yet because it waits for ${joinNames(waitsFor)}.`,
    ),
  unknownOutcome: (requirement: string, outcome: string, outcomes: string[]) =>
    refusal(
      "unknown-outcome",
      `${outcome} is not an outcome of ${requirement}. The outcomes are ${joinNames(outcomes)}.`,
    ),
  rationaleRequired: (outcome: string, requirement: string) =>
    refusal("rationale-required", `${outcome} on ${requirement} needs a reason.`),
  /** An Outcome that satisfies with a condition takes the Condition's text, as a reason is required (2). */
  conditionRequired: (outcome: string, requirement: string) =>
    refusal("condition-required", `${outcome} on ${requirement} needs a condition.`),
  /** A Condition's text with an Outcome that sets none (2). */
  conditionUnexpected: (outcome: string, requirement: string) =>
    refusal("condition-unexpected", `${outcome} on ${requirement} takes no condition.`),
  /** A migration would drop a Milestone an open Condition blocks (2). */
  conditionBlocksMissing: (milestone: string, condition: string) =>
    refusal(
      "condition-blocks-missing",
      `${capitalize(theMilestone(milestone))} is gone from the new version, and the condition ${condition} still blocks it.`,
    ),
  reasonRequired: (verb: string, requirement: string) =>
    refusal("reason-required", `A reason is required to ${verb} ${requirement}.`),
  evidenceReplaced: (requirement: string) =>
    refusal(
      "evidence-replaced",
      `The evidence cited for ${requirement} has been replaced. Cite the current version.`,
    ),
  evidenceUnknown: (requirement: string) =>
    refusal("evidence-unknown", `The evidence cited for ${requirement} is not on this case.`),
  /** A start that brings files, when the starter is asked to submit nothing (wave 7). */
  submitNotAsked: (process: string) =>
    refusal(
      "submit-not-asked",
      `A case under ${process} asks you to submit nothing when it starts. Add its files once it has started.`,
    ),
  /**
   * "Quote is not ready for Submit. The quote is missing.", and what the person does about it,
   * said at the files where they add them: "Add the quote." (clarity critique, requester).
   */
  evidenceMissing: (
    requirement: string,
    outcome: string,
    missing: string[],
    short: string[] = [],
  ) => ({
    ...refusal(
      "evidence-missing",
      `${requirement} is not ready for ${outcome}. ${missing.join(" ")}`,
    ),
    ...(short.length ? { ask: `Add ${joinNames(short)}.` } : {}),
  }),
  /** "The quote is already added to Budget review.", or "... to this case." toward none. */
  evidenceAlreadyAdded: (item: string, requirement?: string) =>
    refusal("evidence-already-added", `${item} is already added to ${requirement ?? "this case"}.`),
  /** A Case holding as many current Evidence items as it may (owner, 2026-10-29). */
  evidenceFull: (max: number) =>
    refusal(
      "evidence-full",
      `This case already holds ${max.toLocaleString("en-US")} evidence items, the most a case can hold. Add a new version of a document already here instead.`,
    ),
  noPolicyVersion: (policy: string, requirement: string, verb: string) =>
    refusal(
      "no-policy-version",
      `No version of ${policy} is in force today, so ${requirement} cannot be ${verb} yet.`,
    ),
  unknownDecision: () => refusal("unknown-decision", "There is no such decision on this case."),
  reconfirmNotNeeded: (requirement: string) =>
    refusal(
      "reconfirm-not-needed",
      `That decision on ${requirement} does not need to be reconfirmed.`,
    ),
  decisionSuperseded: (requirement: string) =>
    refusal(
      "decision-superseded",
      `That decision on ${requirement} has been superseded and cannot be reconfirmed.`,
    ),
  waiveBlocked: (requirement: string, waitsFor: string[]) =>
    refusal(
      "waive-blocked",
      `${requirement} cannot be waived while it waits for ${joinNames(waitsFor)}.`,
    ),
  mandatory: (requirement: string, enforcement: Enforcement, verb: string) =>
    refusal("mandatory", `${requirement} is ${enforcement} and cannot be ${verb}.`),
  vetoed: (requirement: string) =>
    refusal("vetoed", `${requirement} was vetoed. Override the veto or reopen the step first.`),
  notVetoed: (requirement: string) =>
    refusal("not-vetoed", `${requirement} has no veto to override.`),
  claimShared: (requirement: string) =>
    refusal(
      "claim-shared",
      `${requirement} cannot be assigned to one person because it needs more than one person's decision.`,
    ),
  /** A pool of one: the reader is the only one asked, so there is no one to assign it from. */
  onlyYou: (actor: string, requirement: string) =>
    refusal(
      "only-you",
      `${capitalize(actor)} is the only one asked for ${requirement}, so there is nothing to assign.`,
    ),
  /** Stepping aside (wave 7, outside O25): only one who is asked may, and only while others are. */
  asideNotAsked: (actor: string, requirement: string) =>
    refusal(
      "aside-not-asked",
      `${capitalize(actor)} is not asked for ${requirement}, so there is nothing to step aside from.`,
    ),
  /**
   * Stepping aside would leave too few who may decide it for its rule: under "any one" no one else
   * eligible and not barred, under "at least n" fewer than it still needs, and under "all" always,
   * since everyone it asks must decide (wave 7, review B1).
   */
  asideTooFew: (actor: string, requirement: string) =>
    refusal(
      "aside-too-few",
      `Too few others may decide ${requirement} for ${actor} to step aside. Ask whoever manages assignments to reassign it.`,
    ),
  alreadyAssigned: (requirement: string, actors: string[]) =>
    refusal("already-assigned", `${requirement} is already waiting on ${joinNames(actors)}.`),
  notClaimed: (actor: string, requirement: string) =>
    refusal(
      "not-claimed",
      `${capitalize(actor)} is not assigned ${requirement}, so there is nothing to unassign.`,
    ),
  alreadyPresent: (requirement: string) =>
    refusal("already-present", `${requirement} is already on this case.`),
  requirementUnnamed: () => refusal("requirement-unnamed", "Name the step to add."),
  notDiscretionary: (requirement: string) =>
    refusal("not-discretionary", `${requirement} is not ${WHEN_NEEDED}.`),
  invalidRequirement: (messages: string[]) => refusal("invalid-requirement", messages.join(" ")),
  reassignNotEligible: (actor: string, requirement: string) =>
    refusal(
      "reassign-not-eligible",
      `${capitalize(actor)} is not among the people asked on ${requirement}.`,
    ),
  /** Separation of duties bars whom a reassignment names, so no one is asked who would be refused. */
  reassignBarred: (actor: string, requirement: string, other: string) =>
    refusal(
      "reassign-barred",
      `${capitalize(actor)} cannot be asked on ${requirement} because they decided ${other}.`,
    ),
  /** Nor is the person who submitted the case asked on a Requirement `distinctFromSubmitter` keeps from them. */
  reassignSubmitter: (actor: string, requirement: string) =>
    refusal(
      "reassign-barred",
      `${capitalize(actor)} cannot be asked on ${requirement} because they submitted the case.`,
    ),
  remindNoOne: (requirement: string) =>
    refusal(
      "remind-no-one",
      `${capitalize(requirement)} waits on no one, so there is no one to remind.`,
    ),
  /** A person is never reminded of their own work: it waits on the one reminding alone. */
  remindOnlyYou: (requirement: string) =>
    refusal(
      "remind-no-one",
      `${capitalize(requirement)} waits only on you, so there is no one else to remind.`,
    ),
  /** It waits on an App or an Agent alone, and no one is there to be told in its place. */
  remindUnreached: (requirement: string, actor: string) =>
    refusal(
      "remind-no-one",
      `${capitalize(requirement)} waits on ${actor}, which no reminder reaches.`,
    ),
  remindTooSoon: (requirement: string) =>
    refusal(
      "remind-too-soon",
      `You reminded about ${requirement} less than a day ago. Remind again tomorrow.`,
    ),
  remindNotAllowed: (actor: string, requirement: string) =>
    refusal(
      "remind-not-allowed",
      `${capitalize(actor)} cannot remind anyone about ${requirement}. Whoever started the case, or someone who manages assignments, can.`,
    ),
  reassignNoOne: (requirement: string) =>
    refusal("reassign-no-one", `Name at least one person to reassign ${requirement} to.`),
  reassignAll: (requirement: string) =>
    refusal(
      "reassign-all",
      `${requirement} cannot be reassigned because everyone named must decide it.`,
    ),
  reassignNotAllowed: (actor: string, requirement: string) =>
    refusal(
      "reassign-not-allowed",
      `${capitalize(actor)} cannot reassign ${requirement}. Only someone who manages assignments can.`,
    ),
  /** What still open holds `close-case`: Requirements added by command, and Conditions blocking closure, by their text (2). */
  closeBlocked: (requirements: string[], conditions: string[]) =>
    refusal(
      "close-blocked",
      [
        requirements.length &&
          `${joinNames(requirements)} ${requirements.length === 1 ? "was" : "were"} added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
        conditions.length &&
          `The ${conditions.length === 1 ? "condition" : "conditions"} ${joinNames(conditions)} must be met before the case can be closed.`,
      ]
        .filter(Boolean)
        .join(" "),
    ),
  unknownAttribute: (attribute: string) =>
    refusal("unknown-attribute", `There is no attribute ${attribute} on this case.`),
  /**
   * "Purchase request uses Amount in Legal review and the rule table Vendor risk. The form Purchase
   * request sets Amount. Remove it there to archive Amount.", each process's parts as
   * `attributeUses` names them.
   */
  /**
   * Each use the reader can see, by name, then how many others there are, which only an
   * administrator who sees them can remove (wave 7, review S2).
   */
  attributeInUse: (
    attribute: string,
    processes: { process: string; parts: string[] }[],
    forms: string[],
    hidden = 0,
  ) => {
    const named = processes.length + forms.length;
    return refusal(
      "attribute-in-use",
      [
        ...processes.map((p) => `${p.process} uses ${attribute} in ${joinNames(p.parts)}.`),
        ...forms.map((form) => `The form ${form} sets ${attribute}.`),
        ...(hidden
          ? [
              `${named ? "It is also used" : `${attribute} is used`} in ${count(hidden, "place")} you cannot see.`,
            ]
          : []),
        hidden
          ? `${named ? "Remove it there, and ask an administrator about the rest," : "Ask an administrator to remove it there"} to archive ${attribute}.`
          : `Remove it there to archive ${attribute}.`,
      ].join(" "),
    );
  },
  recordAttribute: (attribute: string) =>
    refusal(
      "record-attribute",
      `${attribute} is the record's value; change it as the record's value.`,
    ),
  versionNotReady: () =>
    refusal("version-not-ready", "Only a ready version can be added as evidence."),
  documentArchived: () =>
    refusal("document-archived", "An archived document cannot be added as evidence."),
  notNewer: (version: number) =>
    refusal("not-newer", `This case already runs under version ${version} or later.`),
  projectArchived: (project: string) =>
    refusal(
      "project-archived",
      `${project} is archived, so its cases can be read but nothing starts or changes in it.`,
    ),
  /** A process archived (wave 7, AU-4): no case starts under it and no version is saved. */
  processArchived: (process: string) =>
    refusal("process-archived", `${process} is archived. Restore it first.`),
  /** A version saved for an archived form or policy (review S3), refused as a process's is. */
  definitionArchived: (kind: "form" | "policy", name: string) =>
    kind === "form"
      ? refusal("form-archived", `The form ${name} is archived. Restore it first.`)
      : refusal("policy-archived", `The policy ${name} is archived. Restore it first.`),
  /**
   * A process brought back while its current version names an archived form or policy (review B1),
   * each named, the first's kind its code.
   */
  namesArchived: (process: string, archived: { kind: "form" | "policy"; name: string }[]) => {
    const named = joinNames(archived.map((a) => `the ${a.kind} ${a.name}`));
    const message =
      archived.length === 1
        ? `${process} uses ${named}, which is archived. Restore it first.`
        : `${process} uses ${named}, which are archived. Restore them first.`;
    return archived[0]?.kind === "policy"
      ? refusal("policy-archived", message)
      : refusal("form-archived", message);
  },
  /**
   * A form version that would leave a step of a current process that takes the form in skipped or
   * asking no one (wave 7, authoring review S6): the process named, then the finding, which names
   * the step.
   */
  formSkipsStep: (process: string, finding: string) =>
    refusal("form-in-use", `${process} takes this form in, so this version is refused. ${finding}`),
  /**
   * Clearing an Attribute's default that a step of a current process counts on (wave 7,
   * authoring-fixes review S6, follow-up): each process the reader sees named, with its finding,
   * which names the step; those the reader cannot see counted, never named, their findings left out.
   */
  defaultSkipsStep: (
    attribute: string,
    processes: { process: string; finding: string }[],
    hidden = 0,
  ) => {
    const named = processes.map((p) => p.process);
    const who = named.length
      ? `${joinNames(named)} ${named.length === 1 ? "counts" : "count"}`
      : `${count(hidden, "process", "processes")} you cannot see ${hidden === 1 ? "counts" : "count"}`;
    return refusal(
      "attribute-in-use",
      [
        `${who} on the default of ${attribute}, so it cannot be cleared.`,
        ...processes.map((p) => p.finding),
        ...(named.length && hidden
          ? [
              `${count(hidden, "process", "processes")} you cannot see ${hidden === 1 ? "counts" : "count"} on it too.`,
            ]
          : []),
      ].join(" "),
    );
  },
  /** A form a current process still takes in or asks for, each named, refused archiving (AU-4). */
  formInUse: (form: string, processes: string[]) =>
    refusal(
      "form-in-use",
      `${joinNames(processes)} ${processes.length === 1 ? "uses" : "use"} the form ${form}. Change ${processes.length === 1 ? "it" : "them"} first.`,
    ),
  /** A policy a requirement of a current process still cites, each named, refused archiving (AU-4). */
  policyInUse: (policy: string, citing: { process: string; requirements: string[] }[]) =>
    refusal(
      "policy-in-use",
      `${citing.map((c) => `${joinNames(c.requirements)} in ${c.process}`).join("; ")} ${citing.length === 1 && citing[0]?.requirements.length === 1 ? "cites" : "cite"} the policy ${policy}. Change ${citing.length === 1 && citing[0]?.requirements.length === 1 ? "it" : "them"} first.`,
    ),
  projectHasOpenCases: (project: string, open: number) =>
    refusal(
      "project-has-open-cases",
      `${project} has ${open} open ${open === 1 ? "case. Close it" : "cases. Close them"} before archiving it.`,
    ),
};

/** What a 409 on a command says: the client sent a version of the case that is no longer current. */
export const caseChanged = "The case changed since you last saw it.";

/** An intake answer that differs from the record the case would read in its place, at its field. */
export const intakeDiffers = (attribute: string): string =>
  `This differs from the record's ${attribute}.`;

/** How a status reads inside a refusal: "Budget review cannot be waived because it is already waived." */
export const statusPhrase: Record<RequirementStatus, string> = {
  not_applicable: "does not apply to this case",
  blocked: "has not been decided yet",
  open: "is still open",
  satisfied: "is already satisfied",
  waived: "is already waived",
  vetoed: "has been vetoed",
  needs_reconfirmation: "needs to be reconfirmed",
  withdrawn: "no longer applies",
  ended: "ended with the case",
};
