import {
  type Applicability,
  type Check,
  channels,
  type FormSchema,
  historyCommands,
  type ProcessDefinition,
  type Requirement,
  type RequirementStatus,
  type RuleTable,
} from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  CHECK_ADVICE,
  checkDecidedSentence,
  checkDecideNote,
  checkedFor,
  heldPrompt,
  heldSentence,
  offerSentence,
  overrideConfirmation,
  provingSentence,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
  takenSentence,
  trackRecordSentence,
} from "./check-sentences.ts";
import { emptyEvaluation, preview, run } from "./commands/run.ts";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { consequence, difference } from "./difference.ts";
import { delegationNotice, delegationSentence } from "./evaluate/delegations.ts";
import {
  decisionSentence,
  dueShort,
  dueText,
  noOneAbleCause,
  pendingOf,
  waitingOnPhrase,
  waitingOnShort,
  whoMayReassign,
} from "./evaluate/explain.ts";
import { asks, evaluate, sentTo } from "./evaluate/index.ts";
import {
  addedByOrganization,
  disableConfirmation,
  participantLabel,
  removeConfirmation,
} from "./evaluate/names.ts";
import { findings } from "./findings.ts";
import { check, checkReferences, environment, withChecks } from "./fixtures/checks.ts";
import { participants, partyCase, partyReports } from "./fixtures/participants.ts";
import {
  bothDocuments,
  names,
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decide,
  decision,
  document,
  okAt,
  policies,
  reassignment,
  reconfirmation,
  upload,
} from "./fixtures/state.ts";
import {
  fact,
  people,
  singleAuditFollowUp,
  subawardMonitoring,
  subrecipientCase,
  subrecipientReferences,
} from "./fixtures/subrecipient.ts";
import { largeOrNew, vendorRisk, withTable } from "./fixtures/tables.ts";
import { formChanges } from "./form-changes.ts";
import {
  automaticStart,
  type HistoryNames,
  type HistorySentenceEntry,
  historyLabels,
  historySentence,
  historyStateSentence,
  openSentence,
  remindedWhom,
  standingSentence,
  startSentence,
} from "./history-sentence.ts";
import { evidenceStanding, withSummary } from "./index.ts";
import {
  accessCode,
  addThenDecide,
  approvalCard,
  asOfBeforeStart,
  cantDo,
  caseLine,
  caseStarted,
  caseSubject,
  commentNotice,
  conditionsMet,
  deliveryFailure,
  earlierComments,
  inboxReason,
  jobFailure,
  linkPreview,
  memberSubject,
  noticeAction,
  noticeFooter,
  noticeLead,
  participantNotice,
  participantPage,
  slugLacked,
  stepAside,
  stillNeeded,
  watchStopped,
  yearNotStarted,
} from "./notices.ts";
import { caseChanged, intakeDiffers, refusals, statusPhrase } from "./refusals.ts";
import {
  ASKS_LINE,
  ASKS_UNAVAILABLE,
  askStandingSentence,
  askTally,
  askText,
  returnedLead,
} from "./return-ask-sentences.ts";
import type { Actor, CaseState, Delegation, Fact } from "./state.ts";
import {
  capitalize,
  describeTests,
  factSourceSentence,
  plainDue,
  typeSourceSentence,
} from "./text.ts";
import { verify } from "./verify.ts";
import { unavailableSentence } from "./verify-checks.ts";

/**
 * The rules of docs/glossary.md, "How the product writes", that a test can check, over every
 * sentence the engine renders: its common nouns lowercase except where a sentence opens or in a
 * numbered "Case 4"; names as authored and never quoted; a full stop at the end; no em-dash. Every name the sentences carry is distinctive and capitalized, and contains a common
 * noun, so a name that kept its capitals is told apart from running text that should not have.
 */
const nouns = [
  "Cases?",
  "Requirements?",
  "Steps?",
  "Stages?",
  "Milestones?",
  "Records?",
  "Objects?",
  "Attributes?",
  "Evidence",
  "Decisions?",
  "Outcomes?",
  "Assignments?",
  "Process(?:es)?",
  "Projects?",
  "Roles?",
  "Polic(?:y|ies)",
  "Forms?",
  "Documents?",
  "Versions?",
  "Views?",
  "Members?",
  "Organizations?",
  "Audit packages?",
];
const capitalNoun = new RegExp(`\\b(?:${[...nouns, "Someone"].join("|")})\\b`, "g");

/**
 * The model's words a person never reads (docs/glossary.md, Internal words; interaction standard
 * CP-1), as `tools/biome/internal-words.grit` refuses them in the source's literals: held here too
 * for the sentences the engine composes around names.
 */
const internalWord =
  /\b(?:requirements?|rationale|attach(?:es|ed|ing)?|bind evidence|binding evidence|evidence binding|log in|magic link|past due|pools?|unsent (?:words|text)|case evaluation|its evaluation|claim (?:assignment|it|this)|decision table)\b/i;

/** What a sentence breaks, once the names in it are set aside. */
function breaches(sentence: string, names: readonly string[]): string[] {
  const out: string[] = [];
  const text = [...names]
    .sort((a, b) => b.length - a.length)
    .reduce((s, name) => s.split(name).join("Nym"), sentence);
  for (const m of text.matchAll(capitalNoun)) {
    const before = text.slice(0, m.index);
    const opens = before.trim() === "" || /[.!?]\s+$/.test(before);
    const numbered = m[0] === "Case" && /^ \d/.test(text.slice((m.index ?? 0) + 4));
    if (!opens && !numbered) out.push(`capitalized "${m[0]}"`);
  }
  if (/["“”‘]|(^|[\s(])'|'($|[\s.,;:)])/.test(text)) out.push("quotation mark");
  if (!sentence.trim().endsWith(".")) out.push("no full stop");
  if (sentence.includes("—")) out.push("em-dash");
  const internal = text.match(internalWord);
  if (internal) out.push(`internal word "${internal[0]}"`);
  if (/(^|[.!?]\s+)[a-z]/.test(text)) out.push("lowercase opening");
  if (/\b(?!sign-in\b|for-profit\b)[a-z]+(?:-[a-z0-9]+)+\b/.test(text)) out.push("raw id");
  return out;
}

function expectWritten(sentences: string[], names: readonly string[]): void {
  const broken = sentences
    .map((s) => ({ s, why: breaches(s, names) }))
    .filter((b) => b.why.length > 0);
  expect(broken).toEqual([]);
}

/** Sample names, each a name that contains a common noun. */
const name = {
  requirement: "Vendor Record Review",
  other: "Budget Case Check",
  milestone: "Final Decision",
  outcome: "Accept Version",
  role: "Project Approver",
  policy: "Records Policy",
  actor: "Ada Organization",
  attribute: "Form Amount",
  project: "Case Purchasing",
  check: "Quote Document Check",
  form: "Intake Form",
  field: "Vendor Record Name",
};
const sampleNames = Object.values(name);

describe("how the engine writes", () => {
  it("holds the rules the checker enforces", () => {
    expect(breaches("This case ended on 1 May 2026 as closed.", [])).toEqual([]);
    expect(breaches("Case 4 was returned.", [])).toEqual([]);
    expect(breaches("Evidence cannot be added.", [])).toEqual([]);
    expect(breaches("It applies to every Case.", [])).toEqual(['capitalized "Case"']);
    expect(breaches("'Approval' waits for itself.", [])).toEqual(["quotation mark"]);
    expect(breaches("Approval waits for itself", [])).toEqual(["no full stop"]);
    // "Step" is the on-screen word for a requirement (owner, 23 October 2026).
    expect(breaches("The next step is Approval.", [])).toEqual([]);
    expect(breaches("That requirement is not on this case.", [])).toEqual([
      'internal word "requirement"',
    ]);
    expect(breaches("Budget review is not on this case.", ["Budget review"])).toEqual([]);
    expect(breaches("Final Decision is reached.", ["Final Decision"])).toEqual([]);
    expect(breaches("Started by Someone on 1 May 2026.", [])).toEqual(['capitalized "Someone"']);
    expect(breaches("vendor-record-review is not on the case.", [])).toEqual([
      "lowercase opening",
      "raw id",
    ]);
  });

  it("writes every finding by the rules", () => {
    const r = { id: "r", name: name.requirement };
    const o = { id: "o", name: name.other };
    const m = { id: "m", name: name.milestone };
    const c = { check: { id: "c", name: name.check } };
    const onR = { ...c, requirement: r };
    const rendered = [
      findings.dependencyCycle(r.name, o.name, ["r", "o"]),
      findings.dependencyCycle(r.name, r.name, ["r"]),
      findings.unknownReference(r.name, name.role, "r"),
      findings.unknownCompletion(name.other),
      findings.unsatisfiable(r.name, "no one is asked to decide it", "r"),
      findings.unsatisfiableParty({ requirement: r, attribute: name.attribute, intake: name.form }),
      findings.neverApplies(r, `${name.attribute} is more than 1,000`, ["m"]),
      findings.setOnCase(r, [name.attribute]),
      findings.partySetOnCase(r, name.attribute),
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
      findings.mandatoryBypass({ milestone: m, requirement: r, enforcement: "mandatory" }),
      findings.mandatoryBypass({ milestone: m, requirement: r, enforcement: "strict" }),
      findings.opensAfterEnd({ milestone: m, requirement: r }),
      findings.noFinal(),
      findings.neverSatisfies(r.name, "r"),
      findings.nonHumanJudgement(r.name, "r", "approval"),
      findings.partyAttributeJudgement(r.name, name.attribute, "r", "review"),
      findings.partyAttributeNotParty(r.name, name.attribute, "r"),
      findings.partyAttributeVerifier(r.name, name.attribute, "r", name.outcome),
      findings.partyAttributeSatisfaction(r.name, name.attribute, "r"),
      findings.partyAttributeSignIn(r.name, name.attribute, "r"),
      findings.accessCodeNotParty(r.name, "r"),
      findings.completedByAuthored(r.name, "r"),
      findings.partyAttributeHeldCheck(r.name, name.attribute, "r", name.check),
      findings.partyAttributeEscalation(r.name, name.attribute, "r"),

      findings.partyAttributeFallback(r.name, name.attribute, "r"),
      findings.duplicateDocumentRole(r.name, name.other, "r"),
      findings.sodSelfReference(r.name, "r"),
      findings.sodUnordered({ requirement: r, other: o }),
      findings.sodSubmitter(r.name, "r"),
      findings.sodUnverified(),
      findings.milestoneRequiresDiscretionary({ milestone: m, requirement: r }),
      findings.plannableNotDiscretionary(r.name, "r"),
      findings.returnEmpty(r.name, "r"),
      findings.returnSelf(r.name, "r"),
      findings.stageMembership(r.name, "r"),
      findings.duplicateId("requirements", "r"),
      findings.reservedId(r.name, "r-condition-1-provide"),
      findings.retiredId({ id: "r", name: r.name }, "requirement", "Insurance review"),
      findings.conditionMissing(name.outcome, r.name, "r"),
      findings.conditionUnused(name.outcome, r.name, "r"),
      findings.testTypeMismatch(r.name, name.attribute, "text", "r"),
      findings.ruleOverlap(name.other, 1, 2, false),
      findings.ruleOverlap(name.other, 1, 2, true),
      findings.ruleUnreachable(name.other, 3),
      findings.ruleGap(
        name.other,
        `${name.attribute} is from 25,000 (not included) to 50,000 (not included)`,
      ),
      findings.factType("deadline", r.name, name.attribute, "r"),
      findings.factType("deadline", r.name, name.attribute, "r", true),
      findings.deadlineTwice(r.name, "r"),
      findings.reviewWithoutDeadline(r.name, "r"),
      findings.reminderAfterDeadline(r.name, "r"),
      findings.outlineEmpty("Budget memo"),
      findings.outlineDuplicateHeading("Budget memo", "Finding"),
      findings.outlineUnknownFact("Budget memo", "colour"),
      findings.outlineUnknownRequirement("Budget memo", "Site visit"),
      findings.keyFactUnknown("colour"),
      findings.keyFactDuplicate("amount"),
      findings.deadlineEmpty(r.name, name.attribute, "r"),
      findings.factType("opens", r.name, name.attribute, "r"),
      findings.opensAfterDeadline(r.name, "r"),
      findings.escalationWithoutDeadline(r.name, "r"),
      findings.escalationUnderAll(r.name, "r"),
      findings.escalationToSame(r.name, "r"),
      findings.fallbackUnderAll(r.name, "r"),
      findings.fallbackToSame(r.name, "r"),
      findings.fallbackMissing(r.name, "r"),
      findings.fallbackUnnamed({ requirement: r, role: "Legal", fewest: 2 }),
      findings.fallbackUnnamed({ requirement: r, fewest: 1 }),
      findings.unknownReference(r.name, name.form, "r", true),
      findings.fewEligible({
        requirement: r,
        asOf: new Date("2026-10-22T12:00:00Z"),
        people: 1,
        role: "Legal",
        needed: 1,
        submitter: true,
        partners: [{ name: "Budget review", needed: 1 }],
      }),
      findings.fallbackWithoutSeparation(r.name, "r"),
      findings.mandatoryHolds(r.name, "r"),
      findings.applicabilityExplained(
        r.name,
        `${name.attribute} is at least 25,000`,
        [name.policy],
        "r",
      ),
      findings.applicabilityExplained(r.name, `${name.attribute} is at least 25,000`, [], "r"),
      findings.checkDecidesJudgement(onR, r.name, "review"),
      findings.checkDecideMisplaced(c, name.form),
      findings.checkCannotSatisfy(onR, r.name),
      findings.checkUnknownInput(onR, name.field, name.form),
      findings.checkNoInput(onR),
      findings.checkThresholdRange(onR, "threshold", "1.5"),
      findings.checkThresholdMissing(onR),
      findings.checkExpectsUnknown(onR, "a and b"),
      findings.checkTooFewChoices(onR),
      findings.checkCompareType(onR, "an amount", name.field, "text"),
      findings.checkReturnReason(c, name.form),
      findings.checkNeverRuns(c, name.form),
      findings.checkCapped(onR, "decide", "require"),
      findings.checksUnavailable(c),
      findings.checkUnsupportedAnswer(onR, "a score"),
      findings.checkWeakensSeparation(onR, o),
      findings.checkUnproven(onR, 12, 60),
      findings.checkSettingRaised(onR, "advise", "require", 40, 50),
      findings.checkReads(onR, `${name.field}, quote, and the reviewer's reason`),
    ];
    // unknown-reference has a second and a third form, for a stage's Completes at and an outline's
    // Requirement, check-expects-unknown one
    // for too few choices, and duplicate-id two, for a reserved id and a retired one; one factory
    // writes rule-overlap and rule-conflict, and one the fact type of a deadline and of an opening day;
    // unsatisfiable has a second form, for a party nothing fills; never-applies and set-on-case
    // two factories each.
    expect(new Set(rendered.map((f) => f.code)).size).toBe(Object.keys(findings).length - 6);
    // Each finding's level decides whether a version can be saved, and its ids what it points at.
    expect(
      rendered.map((f) => [
        f.code,
        f.level,
        f.requirementIds ?? [],
        f.milestoneIds ?? [],
        f.checkIds ?? [],
      ]),
    ).toEqual([
      ["dependency-cycle", "blocking", ["r", "o"], [], []],
      ["dependency-cycle", "blocking", ["r"], [], []],
      ["unknown-reference", "blocking", ["r"], [], []],
      ["unknown-reference", "blocking", [], [], []],
      ["unsatisfiable", "blocking", ["r"], [], []],
      ["unsatisfiable", "blocking", ["r"], [], []],
      ["never-applies", "blocking", ["r"], ["m"], []],
      ["set-on-case", "warning", ["r"], [], []],
      ["set-on-case", "warning", ["r"], [], []],
      ["never-applies", "blocking", ["r"], [], []],
      ["never-applies", "blocking", ["r"], [], []],
      ["mandatory-bypass", "blocking", ["r"], ["m"], []],
      ["mandatory-bypass", "blocking", ["r"], ["m"], []],
      ["opens-after-end", "warning", ["r"], ["m"], []],
      ["no-final", "blocking", [], [], []],
      ["never-satisfies", "blocking", ["r"], [], []],
      ["non-human-judgement", "blocking", ["r"], [], []],
      ["party-attribute-judgement", "blocking", ["r"], [], []],
      ["party-attribute-not-party", "blocking", ["r"], [], []],
      ["party-attribute-verifier", "blocking", ["r"], [], []],
      ["party-attribute-satisfaction", "blocking", ["r"], [], []],
      ["party-attribute-sign-in", "blocking", ["r"], [], []],
      ["access-code-not-party", "blocking", ["r"], [], []],
      ["completed-by-authored", "blocking", ["r"], [], []],
      ["party-attribute-held-check", "blocking", ["r"], [], []],
      ["party-attribute-escalation", "blocking", ["r"], [], []],
      ["party-attribute-fallback", "blocking", ["r"], [], []],
      ["duplicate-document-role", "blocking", ["r"], [], []],
      ["sod-self-reference", "blocking", ["r"], [], []],
      ["sod-unordered", "warning", ["r", "o"], [], []],
      ["sod-submitter", "warning", ["r"], [], []],
      ["sod-unverified", "ok", [], [], []],
      ["milestone-requires-discretionary", "warning", ["r"], ["m"], []],
      ["plannable-not-discretionary", "warning", ["r"], [], []],
      ["return-empty", "warning", ["r"], [], []],
      ["return-self", "blocking", ["r"], [], []],
      ["stage-membership", "blocking", ["r"], [], []],
      ["duplicate-id", "blocking", [], [], []],
      ["duplicate-id", "blocking", [], [], []],
      ["duplicate-id", "blocking", ["r"], [], []],
      ["condition-missing", "blocking", ["r"], [], []],
      ["condition-unused", "warning", ["r"], [], []],
      ["test-type-mismatch", "blocking", ["r"], [], []],
      ["rule-overlap", "blocking", [], [], []],
      ["rule-conflict", "blocking", [], [], []],
      ["rule-unreachable", "blocking", [], [], []],
      ["rule-gap", "warning", [], [], []],
      ["deadline-fact-type", "blocking", ["r"], [], []],
      ["deadline-fact-type", "blocking", ["r"], [], []],
      ["deadline-twice", "blocking", ["r"], [], []],
      ["review-without-deadline", "warning", ["r"], [], []],
      ["reminder-after-deadline", "warning", ["r"], [], []],
      ["outline-empty", "blocking", [], [], []],
      ["outline-duplicate-heading", "blocking", [], [], []],
      ["outline-unknown-fact", "blocking", [], [], []],
      ["unknown-reference", "blocking", [], [], []],
      ["key-fact-unknown", "blocking", [], [], []],
      ["key-fact-duplicate", "blocking", [], [], []],
      ["deadline-empty", "blocking", ["r"], [], []],
      ["opens-fact-type", "blocking", ["r"], [], []],
      ["opens-after-deadline", "blocking", ["r"], [], []],
      ["escalation-without-deadline", "blocking", ["r"], [], []],
      ["escalation-under-all", "blocking", ["r"], [], []],
      ["escalation-to-same", "warning", ["r"], [], []],
      ["fallback-under-all", "blocking", ["r"], [], []],
      ["fallback-to-same", "warning", ["r"], [], []],
      ["fallback-missing", "warning", ["r"], [], []],
      ["fallback-unnamed", "ok", ["r"], [], []],
      ["fallback-unnamed", "ok", ["r"], [], []],
      ["unknown-reference", "blocking", ["r"], [], []],
      ["few-eligible", "warning", ["r"], [], []],
      ["fallback-without-separation", "warning", ["r"], [], []],
      ["mandatory-holds", "ok", ["r"], [], []],
      ["applicability-explained", "ok", ["r"], [], []],
      ["applicability-explained", "ok", ["r"], [], []],
      ["check-decides-judgement", "blocking", ["r"], [], ["c"]],
      ["check-decide-misplaced", "blocking", [], [], ["c"]],
      ["check-cannot-satisfy", "blocking", ["r"], [], ["c"]],
      ["check-unknown-input", "blocking", ["r"], [], ["c"]],
      ["check-no-input", "blocking", ["r"], [], ["c"]],
      ["check-threshold-range", "blocking", ["r"], [], ["c"]],
      ["check-threshold-missing", "blocking", ["r"], [], ["c"]],
      ["check-expects-unknown", "blocking", ["r"], [], ["c"]],
      ["check-expects-unknown", "blocking", ["r"], [], ["c"]],
      ["check-compare-type", "blocking", ["r"], [], ["c"]],
      ["check-return-reason", "blocking", [], [], ["c"]],
      ["check-never-runs", "warning", [], [], ["c"]],
      ["check-capped", "warning", ["r"], [], ["c"]],
      ["checks-unavailable", "warning", [], [], ["c"]],
      ["check-unsupported-answer", "warning", ["r"], [], ["c"]],
      ["check-weakens-separation", "warning", ["r", "o"], [], ["c"]],
      ["check-unproven", "warning", ["r"], [], ["c"]],
      ["check-setting-raised", "ok", ["r"], [], ["c"]],
      ["check-reads", "ok", ["r"], [], ["c"]],
    ]);
    const checked = withChecks({
      forms: [
        {
          form: "supplier",
          checks: [
            check("f", "Vendor Form Check", {
              setting: "decide",
              reads: [{ fact: "amount" }, { returnReason: true }],
            }),
          ],
        },
      ],
      documentTypes: [
        {
          type: "quote",
          checks: [
            check("q", name.check, {
              answer: { type: "value", of: "date", compare: { op: "=", with: { fact: "amount" } } },
            }),
          ],
        },
      ],
      requirements: {
        budget: [
          check("b", "Budget Review Check", {
            setting: "decide",
            reads: [],
            answer: { type: "score", min: 1, max: 5, expectAtLeast: 9 },
          }),
        ],
        documents: [check("d", "Record Decision Check", { setting: "decide", threshold: 2 })],
      },
    });
    const verified = [
      ...verify(withMilestone("reviewed", { requires: ["documents"] }), references).findings,
      ...verify(purchaseRequest, references).findings,
      ...verify(checked, checkReferences(environment({ ceiling: "require" }))).findings,
      ...verify(checked, references).findings,
    ];
    expectWritten(
      [...rendered, ...verified].map((f) => f.message),
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "r-condition-1-provide",
        "Procurement policy",
        "Delegation of authority",
        "Vendor Form Check",
        "Budget Review Check",
        "Record Decision Check",
      ],
    );
  });

  it("says each part of a definition in one sentence, by the rules", () => {
    const sentences = definitionSentences(purchaseRequest, references);
    expect(sentences).toEqual({
      requirements: {
        documents:
          "Quote: a submission by anyone with the Requester role, asking for the quote, taking a justification if one is added.",
        budget:
          "Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due within 72 hours.",
        legal:
          "Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
        approval:
          "Approval: an approval by anyone with the Approver role, after the Reviewed milestone, under Delegation of authority, by someone other than whoever submitted the case or decided Quote, due within 10 business days; Reject rejects the case.",
      },
      stages: {
        review:
          "The Review stage begins when the case starts and completes at the Reviewed milestone.",
        decision:
          "The Decision stage begins at the Reviewed milestone and completes at the Approved milestone.",
      },
      milestones: {
        reviewed: "Reviewed requires Quote, Budget review, and Legal review.",
        approved: "Approved requires Approval and ends the case as approved.",
      },
    });
    // Every other clause, over sample names: members, decisions needed, a document's role and
    // minimum, the evidence minimum, a part added only when needed, no one asked, an id no part
    // has, and a milestone that requires nothing.
    const r = { id: "r", name: name.requirement, kind: "acknowledgement" as const };
    const other = (fields: Partial<Requirement>): Requirement => ({
      ...r,
      satisfiedBy: { any: true },
      assignment: { role: name.role },
      ...fields,
    });
    const sampled = definitionSentences(
      {
        ...purchaseRequest,
        requirements: [
          other({ satisfiedBy: { atLeast: 2 }, discretionary: true, deadlineHours: 1 }),
          other({
            id: "o",
            name: name.other,
            satisfiedBy: { all: true },
            assignment: { members: ["ana@example.org", "sam@example.org"] },
            requires: {
              documents: [
                { type: "quote", role: "Signed Form" },
                { type: "budget", min: 2 },
              ],
              evidence: { min: 1 },
            },
          }),
          other({
            id: "n",
            assignment: { members: [] },
            dependsOn: ["gone"],
            distinctFrom: ["gone"],
          }),
        ],
        stages: [{ id: "s", name: name.other, requirements: [], completesAt: "gone" }],
        milestones: [
          { id: "m", name: name.milestone, requires: [] },
          { id: "f", name: name.outcome, requires: ["gone"], final: "approved" },
        ],
      },
      { ...references, policies: [{ slug: "p", name: name.policy }] },
    );
    expect(sampled.requirements).toEqual({
      r: `${name.requirement}: an acknowledgement by anyone with the ${name.role} role, needing 2 decisions, due within 1 hour, added only when needed.`,
      o: `${name.other}: an acknowledgement by ana@example.org and sam@example.org, needing a decision from each person asked, asking for the Signed Form, 2 budget documents, and 1 piece of evidence.`,
      n: `${name.requirement}: an acknowledgement, with no one asked, after gone, by someone other than whoever decided gone.`,
    });
    const worded = definitionSentences(
      {
        ...purchaseRequest,
        requirements: [
          other({
            satisfiedBy: { atLeast: 1 },
            assignment: { members: ["ana@example.org", "sam@example.org"] },
            requires: { documents: [{ type: "quote", min: 1 }] },
            distinctFrom: ["documents", "budget"],
          }),
        ],
      },
      references,
    );
    expect(worded.requirements.r).toBe(
      `${name.requirement}: an acknowledgement by ana@example.org or sam@example.org, asking for the quote, by someone other than whoever decided documents or budget.`,
    );
    expect(sampled.stages).toEqual({
      s: `The ${name.other} stage begins when the case starts and completes at gone.`,
    });
    expect(sampled.milestones).toEqual({
      m: `${name.milestone} requires nothing.`,
      f: `${name.outcome} requires gone and ends the case as approved.`,
    });
    expectWritten(
      [sentences, sampled].flatMap((s) => [
        ...Object.values(s.requirements),
        ...Object.values(s.stages),
        ...Object.values(s.milestones),
      ]),
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "Procurement policy",
        "Delegation of authority",
        "Signed Form",
        "Amount",
      ],
    );
  });

  it("says what a new version changes, one sentence each, by the rules", () => {
    const [documents, budget, , approval] = purchaseRequest.requirements as Requirement[];
    const added = {
      id: "x",
      name: name.other,
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: name.role },
    };
    const edited: ProcessDefinition = {
      ...purchaseRequest,
      intake: "other-form",
      description: "Bought with care.",
      impact: { onFactChange: "keep" },
      requirements: [
        {
          ...(documents as Requirement),
          name: name.requirement,
          satisfiedBy: { all: true },
          assignment: { members: ["ana@example.org", "sam@example.org"] },
          requires: { documents: [{ type: "quote" }, { type: "budget" }] },
        },
        {
          ...(approval as Requirement),
          dependsOn: ["budget"],
          satisfiedBy: { atLeast: 2 },
          enforcement: "mandatory",
          appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 1000 }] }] },
          distinctFrom: ["documents", "budget"],
          deadlineHours: 24,
          deadlineBusinessDays: undefined,
          outcomes: [{ name: "Approve", effect: "satisfies" }],
          requireSignIn: true,
        },
        {
          ...(budget as Requirement),
          kind: "approval",
          dependsOn: ["documents", "x"],
          cites: ["delegation-of-authority"],
          deadlineHours: 48,
          discretionary: true,
          description: "Checks the budget.",
        },
        added,
      ],
      stages: [
        {
          id: "review",
          name: "Intake",
          requirements: ["documents", "x"],
          completesAt: "approved",
        },
        {
          id: "decision",
          name: "Decision",
          requirements: ["approval", "budget"],
          completesAt: "approved",
        },
        { id: "sign-off", name: "Sign-off", requirements: [], completesAt: "approved" },
      ],
      milestones: [
        {
          id: "reviewed",
          name: "Reviewed",
          requires: ["documents", "budget", "x"],
          final: "closed",
        },
        { id: "approved", name: "Approved", requires: ["approval"] },
        { id: "f", name: name.milestone, requires: ["approval"], final: "approved" },
      ],
    };
    const changes = definitionChanges(purchaseRequest, edited, references);
    expect(changes).toEqual([
      `Quote renamed to ${name.requirement}.`,
      `${name.requirement} is now asked of ana@example.org and sam@example.org.`,
      `${name.requirement} now needs a decision from each person asked.`,
      `${name.requirement} now asks for the budget.`,
      `${name.requirement} no longer asks for the justification.`,
      // The justification it took if one was added (min 0) is gone with its entry.
      `Other settings of ${name.requirement} changed.`,
      "Approval now needs 2 decisions.",
      "Approval now waits for Budget review.",
      "Approval no longer waits for the Reviewed milestone.",
      "Approval now applies when Amount is at least 1,000.",
      "Approval now needs a different decider from Budget review.",
      "Approval is now due within 24 hours, not within 10 business days.",
      "Approval is now mandatory.",
      "The outcomes of Approval changed.",
      "Other settings of Approval changed.",
      "Budget review is now an approval.",
      `Budget review now waits for ${name.other}.`,
      "Budget review now cites Delegation of authority.",
      "Budget review no longer cites Procurement policy.",
      "Budget review is now due within 48 hours, not 72.",
      "Budget review is now added only when needed.",
      "Budget review has a new description.",
      "Budget review is now in the Decision stage.",
      `${name.other} added: a review by anyone with the ${name.role} role.`,
      "Legal review removed.",
      "Review stage renamed to Intake.",
      "The Intake stage now completes at the Approved milestone.",
      "The Decision stage now begins when the case starts.",
      "Sign-off stage added.",
      `The Reviewed milestone now requires ${name.other}.`,
      "The Reviewed milestone no longer requires Legal review.",
      "The Reviewed milestone now ends the case as closed.",
      "The Approved milestone no longer ends the case.",
      `${name.milestone} milestone added.`,
      "The intake form changed.",
      "The description of the process changed.",
      "Other settings of the process changed.",
    ]);
    // Against no version every part is added; against itself nothing changes.
    const first = definitionChanges(null, purchaseRequest, references);
    expect(first).toEqual([
      "Quote added: a submission by anyone with the Requester role, asking for the quote, taking a justification if one is added.",
      "Budget review added: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due within 72 hours.",
      "Legal review added: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
      "Approval added: an approval by anyone with the Approver role, after the Reviewed milestone, under Delegation of authority, by someone other than whoever submitted the case or decided Quote, due within 10 business days; Reject rejects the case.",
      "Review stage added.",
      "Decision stage added.",
      "Reviewed milestone added.",
      "Approved milestone added.",
    ]);
    expect(
      definitionChanges(purchaseRequest, structuredClone(purchaseRequest), references),
    ).toEqual([]);
    // A stage and a milestone removed, the rest reordered, settings dropped, and members emptied.
    const [intake, , signOff] = edited.stages as NonNullable<ProcessDefinition["stages"]>;
    const [reviewed, approved] = edited.milestones;
    const dropped = definitionChanges(
      edited,
      {
        ...edited,
        requirements: edited.requirements.map((r) => {
          const { description: _d, deadlineHours: _h, discretionary: _x, ...kept } = r;
          const { appliesWhen: _a, enforcement: _e, ...applying } = r;
          if (r.id === "budget") return kept;
          if (r.id === "approval") return { ...applying, distinctFrom: ["budget"] };
          return r.id === "documents" ? { ...r, assignment: { members: [] } } : r;
        }),
        stages: [signOff, { ...intake, entersWhen: "approved" }] as typeof edited.stages,
        milestones: [approved, reviewed] as typeof edited.milestones,
      },
      references,
    );
    expect(dropped).toEqual([
      `${name.requirement} is now asked of no one.`,
      "Approval now applies to every case.",
      `Approval no longer needs a different decider from ${name.requirement}.`,
      "Approval is no longer mandatory.",
      "Approval is now in no stage.",
      "Budget review no longer has a deadline.",
      "Budget review is no longer added only when needed.",
      "Budget review no longer has a description.",
      "Budget review is now in no stage.",
      "The Intake stage now begins at the Approved milestone.",
      "Decision stage removed.",
      "The order of the stages changed.",
      `${name.milestone} milestone removed.`,
      "The order of the milestones changed.",
    ]);
    expectWritten(
      [...changes, ...first, ...dropped],
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "Intake",
        "Sign-off",
        "Procurement policy",
        "Delegation of authority",
        "Amount",
      ],
    );
  });

  it("writes every refusal by the rules", () => {
    const r = name.requirement;
    const rendered = [
      refusals.ended("closed", at(1)),
      refusals.processArchived("Purchase request"),
      refusals.definitionArchived("form", "Purchase request"),
      refusals.namesArchived("Purchase request", [
        { kind: "form", name: "Purchase request" },
        { kind: "policy", name: "Procurement policy" },
      ]),
      refusals.formInUse("Purchase request", ["Purchase request", "Travel request"]),
      refusals.formSkipsStep("Purchase request", "Legal review never applies."),
      refusals.policyInUse("Procurement policy", [
        { process: "Purchase request", requirements: [r, "Legal review"] },
      ]),
      refusals.notEnded(),
      refusals.permission(name.actor, "close this case"),
      refusals.completedByOperation(r),
      refusals.notHuman(name.actor, `decide ${r}`),
      refusals.notHuman(name.actor, `override the veto on ${r}`),
      refusals.notEligible(name.actor, `decide ${r}`),
      refusals.notEligible(name.actor, `add evidence toward ${r}`),
      refusals.noDecidingCheck(name.actor, r),
      refusals.appNotNamed(name.actor, r),
      refusals.separationOfDuties(name.actor, name.other, r),
      refusals.submitterBarred(name.actor, r),
      refusals.noDelegation(name.actor, name.other, r),
      refusals.alreadyDecided(name.actor, r),
      refusals.unknownRequirement(),
      refusals.typeNotNeeded(r, "Budget"),
      refusals.typeNotNeeded(r, undefined),
      refusals.removedRequirement(r, at(1)),
      refusals.notOpen(r, "decided", "satisfied"),
      refusals.evidenceTargetClosed(r, "withdrawn"),
      refusals.blocked(r, "decided", [name.other, `the ${name.milestone} milestone`]),
      refusals.blocked(r, "removed", [`the ${name.milestone} milestone`]),
      refusals.unknownOutcome(r, "Maybe", [name.outcome, "Return"]),
      refusals.rationaleRequired(name.outcome, r),
      refusals.conditionRequired(name.outcome, r),
      refusals.conditionUnexpected(name.outcome, r),
      refusals.conditionBlocksMissing(name.milestone, name.field),
      refusals.reasonRequired("waive", r),
      refusals.evidenceReplaced(r),
      refusals.evidenceUnknown(r),
      refusals.evidenceMissing(r, name.outcome, ["The quote is missing."]),
      refusals.submitNotAsked(name.project),
      refusals.evidenceAlreadyAdded("The quote", r),
      refusals.evidenceAlreadyAdded(name.other),
      refusals.evidenceFull(1000),
      refusals.noPolicyVersion(name.policy, r, "reconfirmed"),
      refusals.unknownDecision(),
      refusals.reconfirmNotNeeded(r),
      refusals.decisionSuperseded(r),
      refusals.waiveBlocked(r, [name.other]),
      refusals.mandatory(r, "mandatory", "removed"),
      refusals.mandatory(r, "strict", "waived"),
      refusals.vetoed(r),
      refusals.notVetoed(r),
      refusals.claimShared(r),
      refusals.alreadyAssigned(r, [name.actor]),
      refusals.notClaimed(name.actor, r),
      refusals.onlyYou(name.actor, r),
      refusals.asideNotAsked(name.actor, r),
      refusals.asideTooFew(name.actor, r),
      refusals.alreadyPresent(r),
      refusals.requirementUnnamed(),
      refusals.notDiscretionary(name.requirement),
      refusals.invalidRequirement([`${r} waits for itself.`]),
      refusals.reassignNotEligible(name.actor, r),
      refusals.reassignBarred(name.actor, r, name.other),
      refusals.reassignSubmitter(name.actor, r),
      refusals.reassignNoOne(r),
      refusals.reassignAll(r),
      refusals.reassignNotAllowed(name.actor, r),
      refusals.remindNoOne(r),
      refusals.remindOnlyYou(r),
      refusals.remindUnreached(r, name.actor),
      refusals.remindTooSoon(r),
      refusals.remindNotAllowed(name.actor, r),
      refusals.closeBlocked([r], []),
      refusals.closeBlocked([r, name.other], []),
      refusals.closeBlocked([], [name.other]),
      refusals.closeBlocked([r], [name.other, name.field]),
      refusals.unknownAttribute(name.attribute),
      refusals.recordAttribute(name.attribute),
      refusals.versionNotReady(),
      refusals.documentArchived(),
      refusals.notNewer(3),
      refusals.attributeInUse(
        name.attribute,
        [{ process: name.project, parts: [r, name.other] }],
        [name.policy],
      ),
      refusals.attributeInUse(name.attribute, [], [name.policy], 2),
      refusals.attributeInUse(name.attribute, [], [], 1),
      refusals.defaultSkipsStep(name.attribute, [
        { process: name.project, finding: `${r} never applies.` },
      ]),
      refusals.defaultSkipsStep(
        name.attribute,
        [
          { process: name.project, finding: `${r} never applies.` },
          { process: name.other, finding: `${name.other} never applies.` },
        ],
        2,
      ),
      refusals.defaultSkipsStep(name.attribute, [], 1),
      refusals.projectArchived(name.project),
      refusals.projectHasOpenCases(name.project, 1),
      refusals.projectHasOpenCases(name.project, 3),
      refusals.checkHeld(1),
      refusals.checkHeld(2),
      refusals.checkStale(),
      refusals.intakeCheckRequired(),
    ];
    // not-eligible has a second and third sentence, for the Check Actor where no check may decide
    // and for an App the process does not name, separation-of-duties and reassign-barred one
    // each for the person who submitted the case, and remind-no-one two, for waiting only on you
    // and on an Actor no reminder reaches, and form-archived one for a process naming an archived
    // form (review B1), and form-in-use one for a form version that would skip a step (authoring
    // review S6), and attribute-in-use one for a cleared default a step counts on (its follow-up).
    expect(new Set(rendered.map((x) => x.code)).size).toBe(Object.keys(refusals).length - 9);
    // The codes are the contract's and each sentence is pinned, as the person reads it.
    expect(rendered.map((x) => [x.code, x.message])).toEqual([
      ["case-ended", "This case ended on 1 May 2026 as closed."],
      ["process-archived", "Purchase request is archived. Restore it first."],
      ["form-archived", "The form Purchase request is archived. Restore it first."],
      [
        "form-archived",
        "Purchase request uses the form Purchase request and the policy Procurement policy, which are archived. Restore them first.",
      ],
      [
        "form-in-use",
        "Purchase request and Travel request use the form Purchase request. Change them first.",
      ],
      [
        "form-in-use",
        "Purchase request takes this form in, so this version is refused. Legal review never applies.",
      ],
      [
        "policy-in-use",
        "Vendor Record Review and Legal review in Purchase request cite the policy Procurement policy. Change them first.",
      ],
      ["not-ended", "This case has not ended, so it cannot be reopened."],
      ["not-permitted", `${name.actor} does not have permission to close this case.`],
      ["completed-by-operation", `${r} is done by setting the access code.`],
      ["not-a-person", `${name.actor} is not a person, so it cannot decide ${r}.`],
      ["not-a-person", `${name.actor} is not a person, so it cannot override the veto on ${r}.`],
      [
        "not-eligible",
        `${name.actor} may not decide ${r} because they are not among the people asked.`,
      ],
      [
        "not-eligible",
        `${name.actor} may not add evidence toward ${r} because they are not among the people asked.`,
      ],
      ["not-eligible", `${name.actor} cannot decide ${r} because no check on it is set to decide.`],
      [
        "not-eligible",
        `${name.actor} cannot decide ${r} because the process does not name it there. It can add evidence.`,
      ],
      [
        "separation-of-duties",
        `${name.actor} cannot decide ${r} because they decided ${name.other}.`,
      ],
      ["separation-of-duties", `${name.actor} cannot decide ${r} because they submitted the case.`],
      ["no-delegation", `${name.actor} holds no delegation from ${name.other} for ${r}.`],
      ["already-decided", `${name.actor} has already decided ${r}.`],
      ["unknown-requirement", "That step is not on this case."],
      ["type-not-needed", `${r} asks for no budget.`],
      ["type-not-needed", `${r} asks for no document of that kind.`],
      ["requirement-removed", `${r} was removed from this case on 1 May 2026.`],
      ["not-open", `${r} cannot be decided because it is already satisfied.`],
      [
        "evidence-target-closed",
        `Evidence cannot be added toward ${r} because it no longer applies.`,
      ],
      [
        "blocked",
        `${r} cannot be decided yet because it waits for ${name.other} and the ${name.milestone} milestone.`,
      ],
      [
        "blocked",
        `${r} cannot be removed yet because it waits for the ${name.milestone} milestone.`,
      ],
      [
        "unknown-outcome",
        `Maybe is not an outcome of ${r}. The outcomes are ${name.outcome} and Return.`,
      ],
      ["rationale-required", `${name.outcome} on ${r} needs a reason.`],
      ["condition-required", `${name.outcome} on ${r} needs a condition.`],
      ["condition-unexpected", `${name.outcome} on ${r} takes no condition.`],
      [
        "condition-blocks-missing",
        `The ${name.milestone} milestone is gone from the new version, and the condition ${name.field} still blocks it.`,
      ],
      ["reason-required", `A reason is required to waive ${r}.`],
      [
        "evidence-replaced",
        `The evidence cited for ${r} has been replaced. Cite the current version.`,
      ],
      ["evidence-unknown", `The evidence cited for ${r} is not on this case.`],
      ["evidence-missing", `${r} is not ready for ${name.outcome}. The quote is missing.`],
      [
        "submit-not-asked",
        `A case under ${name.project} asks you to submit nothing when it starts. Add its files once it has started.`,
      ],
      ["evidence-already-added", `The quote is already added to ${r}.`],
      ["evidence-already-added", `${name.other} is already added to this case.`],
      [
        "evidence-full",
        "This case already holds 1,000 evidence items, the most a case can hold. Add a new version of a document already here instead.",
      ],
      [
        "no-policy-version",
        `No version of ${name.policy} is in force today, so ${r} cannot be reconfirmed yet.`,
      ],
      ["unknown-decision", "There is no such decision on this case."],
      ["reconfirm-not-needed", `That decision on ${r} does not need to be reconfirmed.`],
      [
        "decision-superseded",
        `That decision on ${r} has been superseded and cannot be reconfirmed.`,
      ],
      ["waive-blocked", `${r} cannot be waived while it waits for ${name.other}.`],
      ["mandatory", `${r} is mandatory and cannot be removed.`],
      ["mandatory", `${r} is strict and cannot be waived.`],
      ["vetoed", `${r} was vetoed. Override the veto or reopen the step first.`],
      ["not-vetoed", `${r} has no veto to override.`],
      [
        "claim-shared",
        `${r} cannot be assigned to one person because it needs more than one person's decision.`,
      ],
      ["already-assigned", `${r} is already waiting on ${name.actor}.`],
      ["not-claimed", `${name.actor} is not assigned ${r}, so there is nothing to unassign.`],
      ["only-you", `${name.actor} is the only one asked for ${r}, so there is nothing to assign.`],
      [
        "aside-not-asked",
        `${name.actor} is not asked for ${r}, so there is nothing to step aside from.`,
      ],
      [
        "aside-too-few",
        `Too few others may decide ${r} for ${name.actor} to step aside. Ask whoever manages assignments to reassign it.`,
      ],
      ["already-present", `${r} is already on this case.`],
      ["requirement-unnamed", "Name the step to add."],
      ["not-discretionary", `${r} is not added only when needed.`],
      ["invalid-requirement", `${r} waits for itself.`],
      ["reassign-not-eligible", `${name.actor} is not among the people asked on ${r}.`],
      [
        "reassign-barred",
        `${name.actor} cannot be asked on ${r} because they decided ${name.other}.`,
      ],
      ["reassign-barred", `${name.actor} cannot be asked on ${r} because they submitted the case.`],
      ["reassign-no-one", `Name at least one person to reassign ${r} to.`],
      ["reassign-all", `${r} cannot be reassigned because everyone named must decide it.`],
      [
        "reassign-not-allowed",
        `${name.actor} cannot reassign ${r}. Only someone who manages assignments can.`,
      ],
      ["remind-no-one", `${r} waits on no one, so there is no one to remind.`],
      ["remind-no-one", `${r} waits only on you, so there is no one else to remind.`],
      ["remind-no-one", `${r} waits on ${name.actor}, which no reminder reaches.`],
      ["remind-too-soon", `You reminded about ${r} less than a day ago. Remind again tomorrow.`],
      [
        "remind-not-allowed",
        `${name.actor} cannot remind anyone about ${r}. Whoever started the case, or someone who manages assignments, can.`,
      ],
      [
        "close-blocked",
        `${r} was added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
      ],
      [
        "close-blocked",
        `${r} and ${name.other} were added to this case and must be satisfied, waived, or withdrawn before the case can be closed.`,
      ],
      ["close-blocked", `The condition ${name.other} must be met before the case can be closed.`],
      [
        "close-blocked",
        `${r} was added to this case and must be satisfied, waived, or withdrawn before the case can be closed. The conditions ${name.other} and ${name.field} must be met before the case can be closed.`,
      ],
      ["unknown-attribute", `There is no attribute ${name.attribute} on this case.`],
      [
        "record-attribute",
        `${name.attribute} is the record's value; change it as the record's value.`,
      ],
      ["version-not-ready", "Only a ready version can be added as evidence."],
      ["document-archived", "An archived document cannot be added as evidence."],
      ["not-newer", "This case already runs under version 3 or later."],
      [
        "attribute-in-use",
        `${name.project} uses ${name.attribute} in ${r} and ${name.other}. The form ${name.policy} sets ${name.attribute}. Remove it there to archive ${name.attribute}.`,
      ],
      // Uses the reader cannot see are counted, never named (wave 7, review S2).
      [
        "attribute-in-use",
        `The form ${name.policy} sets ${name.attribute}. It is also used in 2 places you cannot see. Remove it there, and ask an administrator about the rest, to archive ${name.attribute}.`,
      ],
      [
        "attribute-in-use",
        `${name.attribute} is used in 1 place you cannot see. Ask an administrator to remove it there to archive ${name.attribute}.`,
      ],
      [
        "attribute-in-use",
        `${name.project} counts on the default of ${name.attribute}, so it cannot be cleared. ${r} never applies.`,
      ],
      [
        "attribute-in-use",
        `${name.project} and ${name.other} count on the default of ${name.attribute}, so it cannot be cleared. ${r} never applies. ${name.other} never applies. 2 processes you cannot see count on it too.`,
      ],
      [
        "attribute-in-use",
        `1 process you cannot see counts on the default of ${name.attribute}, so it cannot be cleared.`,
      ],
      [
        "project-archived",
        `${name.project} is archived, so its cases can be read but nothing starts or changes in it.`,
      ],
      ["project-has-open-cases", `${name.project} has 1 open case. Close it before archiving it.`],
      [
        "project-has-open-cases",
        `${name.project} has 3 open cases. Close them before archiving it.`,
      ],
      ["check-held", "This cannot be submitted yet. 1 check needs a fix or a reason."],
      ["check-held", "This cannot be submitted yet. 2 checks need a fix or a reason."],
      ["check-stale", "This changed after it was checked. Check it again."],
      [
        "intake-check-required",
        "Only a person can start a case of this process, since its intake form has a check set to require.",
      ],
    ]);
    // How each status reads inside a refusal.
    const statuses = (Object.keys(statusPhrase) as RequirementStatus[]).map(
      (status) => refusals.notOpen(r, "waived", status).message,
    );
    expect(statuses).toEqual(
      [
        "does not apply to this case",
        "has not been decided yet",
        "is still open",
        "is already satisfied",
        "is already waived",
        "has been vetoed",
        "needs to be reconfirmed",
        "no longer applies",
        "ended with the case",
      ].map((phrase) => `${r} cannot be waived because it ${phrase}.`),
    );
    expectWritten(
      [...rendered.map((x) => x.message), ...statuses],
      [...sampleNames, "Maybe", "Return"],
    );
  });

  it("says a stale version, an intake answer that differs, and each label by the rules", () => {
    const said: string[] = [
      caseChanged,
      intakeDiffers(name.attribute),
      historyLabels.version(name.project, 2),
      String(
        historyLabels.evidence({ document_name: name.policy, version_number: 2, form_name: null }),
      ),
      String(
        historyLabels.evidence({ document_name: null, version_number: null, form_name: name.role }),
      ),
      historyLabels.theResponse(name.role),
    ];
    expect(said).toEqual([
      "The case changed since you last saw it.",
      `This differs from the record's ${name.attribute}.`,
      `${name.project} version 2`,
      `${name.policy} version 2`,
      `${name.role} response`,
      `the ${name.role} response`,
    ]);
    expect(
      historyLabels.evidence({ document_name: null, version_number: null, form_name: null }),
    ).toBeNull();
    // A label is a name inside a sentence, so it is checked as one.
    expectWritten(
      [...said.slice(0, 2), ...said.slice(2).map((label) => `${capitalize(label)} was added.`)],
      sampleNames,
    );
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  it("writes every explanation and difference by the rules", () => {
    const state = (patch: Partial<CaseState> = {}) => renamed(caseWith(patch));
    const quote = document(2, "documents", "doc-quote", "v1");
    const states = [
      state(),
      state({ facts: { amount: 100 } }),
      state({
        evidence: [quote],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      state({
        evidence: [quote, document(5, "documents", "doc-quote", "v2")],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      state({
        changes: [
          change(3, { kind: "waived", requirementId: "legal", reason: "Covered" }),
          change(4, { kind: "ended", state: "closed", reason: "Done." }),
        ],
      }),
    ];
    states.push(
      { ...state(), names: { ...state().names, project: "Zed Project Office" } },
      state({
        eligibility: { ...caseWith().eligibility, documents: ["ana", "kim"] },
        reassignments: [reassignment(2, "documents", ["kim"])],
      }),
      // A pool that asks no one.
      state({ eligibility: { ...caseWith().eligibility, documents: [] } }),
    );
    const sentences: string[] = [];
    for (const s of states) {
      for (const reader of [...Object.values(actors), undefined]) {
        const e = evaluate(s, at(80), reader, reader?.id);
        sentences.push(...e.blockers, ...(e.headline ? [e.headline] : []));
        for (const r of e.requirements) {
          sentences.push(r.whyRequired, r.explanation, ...r.evidence.missing, ...r.evidence.stale);
          sentences.push(...r.evidence.superseded, ...r.barred.map((b) => b.reason));
          sentences.push(...r.evidence.accepts.flatMap((t) => t.replaces?.sentence ?? []));
          sentences.push(...r.needsReconfirmation.map((n) => n.trigger), r.reasonHelp);
          sentences.push(...[r.whyYouMayAct, r.dueSentence].filter((x) => x !== null));
        }
        for (const x of [...e.stages, ...e.milestones]) sentences.push(x.explanation);
        if (reader) {
          for (const v of asks(s, at(80), reader).values()) {
            sentences.push(...[v.ask].filter((x) => x !== null));
          }
        }
      }
      for (const standing of evidenceStanding(s).values()) {
        sentences.push(
          ...[standing.staleSentence, standing.supersededSentence].filter((x) => x !== null),
        );
      }
    }
    const reviewed = states[2] as CaseState;
    for (const [input, actor] of [
      [
        { command: "decide", requirementId: "approval", decisionId: "d9", outcome: "Approve" },
        actors.kim,
      ],
      [
        {
          command: "decide",
          requirementId: "approval",
          decisionId: "d9",
          outcome: "Return",
          rationale: "Out of date",
        },
        actors.kim,
      ],
      [
        { command: "decide", requirementId: "legal", decisionId: "d9", outcome: "Approve" },
        actors.lee,
      ],
      [{ command: "set-fact", attribute: "amount", value: 10 }, actors.kim],
    ] as const) {
      const p = preview(reviewed, input, actor, at(9));
      if (!p.ok) {
        sentences.push(p.refusal.message);
        continue;
      }
      const act = input.command === "decide" ? input : undefined;
      sentences.push(
        `Doing this ${consequence(p.before, p.after, {
          caseName: "Case 4",
          ...(act ? { requirementId: act.requirementId, outcome: act.outcome } : {}),
        })}`,
      );
    }
    for (const input of [
      { command: "set-fact", attribute: "amount", value: 10 },
      { command: "waive-requirement", requirementId: "legal", reason: "Covered" },
      { command: "close-case", reason: "Withdrawn by the requester" },
    ] as const) {
      const r = run(states[0] as CaseState, input, actors.kim, at(9));
      sentences.push(
        ...(r.ok
          ? [...r.difference.sentences, ...(r.difference.unattended ?? [])]
          : [r.refusal.message]),
      );
    }
    // A requirement the case added from its version, withdrawn by a newer version that drops it.
    const optional = {
      ...(purchaseRequest.requirements[1] as Requirement),
      id: "optional",
      name: name.other,
      discretionary: true,
    };
    const fuller = caseWith({
      definition: { ...purchaseRequest, requirements: [...purchaseRequest.requirements, optional] },
    });
    const added = run(
      fuller,
      { command: "add-requirement", requirementId: "optional", reason: "Large order" },
      actors.kim,
      at(9),
    );
    const migrated = added.ok
      ? run(
          added.state,
          { command: "migrate-case", definition: purchaseRequest },
          actors.kim,
          at(10),
        )
      : added;
    const withdrawn = migrated.ok ? migrated.difference.sentences : [];
    expect(withdrawn).toContain(`This withdraws ${name.other}.`);
    sentences.push(...withdrawn);
    expect(sentences.length).toBeGreaterThan(100);
    expect(sentences).toContain("Zed Budget review ended with the case.");
    expectWritten(sentences, [
      name.other,
      ...stateNames(states[0] as CaseState),
      "Zed Project Office",
      "you",
      "You",
    ]);
  });

  it("says what a command does past what its own words name, by the rules", () => {
    const quote = document(2, "documents", "doc-quote", "v1");
    const justification = document(2, "documents", "doc-just", "v1", {
      documentTypeSlug: "justification",
    });
    const submitted = caseWith({
      evidence: [quote, justification],
      decisions: [
        decision(3, "documents", "ana", {
          outcome: "Submit",
          evidenceIds: [quote.id, justification.id],
        }),
      ],
      lastSequence: 3,
    });
    const said = (s: CaseState, input: Parameters<typeof preview>[1], requirementId?: string) => {
      const p = preview(s, input, actors.kim, at(9));
      if (!p.ok) throw new Error(p.refusal.message);
      return consequence(p.before, p.after, {
        caseName: "Case 4",
        ...(requirementId ? { requirementId } : {}),
      });
    };
    // A new version of a submitted quote: the template names the document, not the requirement.
    const newer = {
      command: "add-evidence",
      evidenceId: "e-new",
      kind: "document",
      requirementId: "documents",
      documentId: "doc-quote",
      documentVersionId: "v2",
      documentCurrentVersionId: "v2",
      documentTypeSlug: "quote",
    } as const;
    const sentences = [
      said(submitted, newer),
      said(submitted, newer, "documents"),
      said(
        caseWith({
          ...submitted,
          decisions: [
            ...submitted.decisions,
            decision(4, "budget", "sam"),
            decision(5, "legal", "lee"),
          ],
          lastSequence: 5,
        }),
        { command: "reopen-requirement", requirementId: "budget", reason: "Recheck." },
        "budget",
      ),
      said(
        caseWith(),
        { command: "waive-requirement", requirementId: "documents", reason: "On file." },
        "documents",
      ),
    ];
    expect(sentences).toEqual([
      "requires Quote to reconfirm. Waiting on Ana Ruiz for Quote.",
      "changes nothing else. Waiting on Ana Ruiz for Quote.",
      "means the Reviewed milestone would no longer be reached. Waiting on Sam Lee for Budget review.",
      "opens Budget review and Legal review. Waiting on Sam Lee for Budget review and on Lee Park for Legal review.",
    ]);
    expectWritten(
      sentences.map((fragment) => `Doing this ${fragment}`),
      [...stateNames(caseWith())],
    );
    // A start previewed by its requester, as the case reads to them.
    const started = consequence(emptyEvaluation, evaluate(caseWith(), at(9), undefined, "ana"), {
      caseName: "the case",
    });
    expect(started).toBe(
      "introduces Quote, Budget review, Legal review, and Approval. Waiting on you for Quote.",
    );
    expectWritten([`Starting it ${started}`], [...stateNames(caseWith()), "You", "you"]);
  });

  it("says when a requirement a command introduces asks no one", () => {
    const requirement = {
      id: "insurance",
      name: "Insurance Record Check",
      kind: "acknowledgement",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    } as const;
    const adding = (s: CaseState) => {
      const p = preview(
        s,
        { command: "add-requirement", requirement, reason: "Insurer asks", references },
        actors.kim,
        at(9),
      );
      if (!p.ok) throw new Error(p.refusal.message);
      const act = { caseName: "Case 4", requirementId: "insurance" };
      return {
        sentences: [...p.difference.sentences, consequence(p.before, p.after, act)],
        unattended: p.difference.unattended,
      };
    };
    const unasked = adding(caseWith());
    expect(unasked).toEqual({
      sentences: ["This introduces Insurance Record Check.", "changes nothing else."],
      unattended: ["No one is currently able to act on Insurance Record Check."],
    });
    expectWritten(unasked.unattended ?? [], ["Insurance Record Check"]);
    const asked = caseWith({ eligibility: { ...caseWith().eligibility, insurance: ["sam"] } });
    expect(adding(asked)).toEqual({
      sentences: [
        "This introduces Insurance Record Check.",
        "changes nothing else. Waiting on Ana Ruiz for Quote and on Sam Lee for Insurance Record Check.",
      ],
      unattended: [],
    });
  });

  it("counts what is missing without guessing the plural of an authored name", () => {
    const s = caseWith({
      definition: withRequirement("documents", {
        requires: { documents: [{ type: "policy", min: 2 }, { type: "justification" }] },
      }),
      names: {
        ...caseWith().names,
        documentTypes: { ...caseWith().names.documentTypes, policy: "Policy" },
      },
    });
    const documents = evaluate(s, at(9)).requirements.find((r) => r.id === "documents");
    const ask = asks(s, at(9), actors.ana).get("documents")?.ask;
    expect(documents?.evidence.needs).toEqual(["2 policy documents", "justification"]);
    expect(documents?.evidence.missing).toEqual([
      "2 more policy documents are missing.",
      "The justification is missing.",
    ]);
    expect(ask).toBe("Add 2 more policy documents and the justification to Quote.");
    expectWritten([...(documents?.evidence.missing ?? []), ask ?? ""], ["Quote"]);
    const pieces = caseWith({
      definition: withRequirement("documents", { requires: { evidence: { min: 2 } } }),
    });
    expect(asks(pieces, at(9), actors.ana).get("documents")?.ask).toBe(
      "Add 2 more pieces of evidence to Quote.",
    );
  });

  it("says what each requirement asks of the reader, by its kind and state", () => {
    const quote = document(2, "documents", "doc-quote", "v1");
    const justification = document(2, "documents", "doc-just", "v1", {
      documentTypeSlug: "justification",
    });
    const ask = (s: CaseState, actor: (typeof actors)[keyof typeof actors], id: string) =>
      asks(s, at(9), actor).get(id)?.ask;
    // A submission short of two documents, as the purchase request asked before wave 7.
    const fresh = caseWith({ definition: bothDocuments });
    expect(ask(fresh, actors.ana, "documents")).toBe(
      "Add the quote and the justification to Quote.",
    );
    expect(
      ask(caseWith({ definition: bothDocuments, evidence: [quote] }), actors.ana, "documents"),
    ).toBe("Add the justification to Quote.");
    // The justification it takes if one is added is never asked for.
    expect(ask(caseWith(), actors.ana, "documents")).toBe("Add the quote to Quote.");
    expect(ask(caseWith({ evidence: [quote] }), actors.ana, "documents")).toBe("Submit Quote.");
    const submitted = caseWith({ evidence: [quote, justification] });
    expect(ask(submitted, actors.ana, "documents")).toBe("Submit Quote.");
    expect(ask(fresh, actors.sam, "budget")).toBe("Budget review waits for Quote.");
    const reviewed = caseWith({
      evidence: [quote, justification],
      decisions: [decision(3, "documents", "ana"), decision(4, "budget", "sam")],
    });
    expect(ask(reviewed, actors.sam, "budget")).toBeNull();
    expect(ask(reviewed, actors.lee, "legal")).toBe("Decide on Legal review.");
    expect(ask(reviewed, actors.kim, "approval")).toBe(
      "Approval waits for the Reviewed milestone.",
    );
    const replaced = caseWith({
      evidence: [quote, justification, document(5, "documents", "doc-quote", "v2")],
      decisions: [
        decision(3, "documents", "ana"),
        decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    expect(ask(replaced, actors.sam, "budget")).toBe("Reconfirm your decision on Budget review.");
    expect(ask(replaced, actors.kim, "budget")).toBeNull();
    const another = caseWith({
      ...replaced,
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
    });
    expect(ask(another, actors.lee, "budget")).toBe("Reconfirm the decision on Budget review.");
    const acknowledged = caseWith({
      definition: {
        ...purchaseRequest,
        requirements: purchaseRequest.requirements.map((r) =>
          r.id === "documents"
            ? {
                id: r.id,
                name: "Delivery",
                kind: "acknowledgement",
                satisfiedBy: { any: true },
                assignment: r.assignment,
              }
            : r,
        ),
      },
    });
    expect(ask(acknowledged, actors.ana, "documents")).toBe("Acknowledge Delivery.");
    // Every kind in the closed list is asked in its own words.
    const kinds = new Set(
      [fresh, reviewed, acknowledged].flatMap((s) => s.definition.requirements.map((r) => r.kind)),
    );
    expect([...kinds].sort()).toEqual(["acknowledgement", "approval", "review", "submission"]);
    const sentences = [fresh, submitted, reviewed, replaced, acknowledged].flatMap((s) =>
      Object.values(actors).flatMap((actor) =>
        [...asks(renamed(s), at(9), actor).values()].flatMap((v) => (v.ask ? [v.ask] : [])),
      ),
    );
    expectWritten(sentences, [...stateNames(renamed(fresh)), "Zed Delivery"]);
  });

  it("words whom a list row's requirement waits on as the case page does", () => {
    const phrase = (fields: Partial<Parameters<typeof waitingOnPhrase>[0]>) =>
      waitingOnPhrase({
        actorIds: [],
        roles: [],
        poolAsksReader: false,
        actors: names.actors,
        ...fields,
      });
    expect(phrase({ actorIds: ["ana"], reader: "ana" })).toBe("waiting on you");
    expect(phrase({ actorIds: ["kim", "ana"], reader: "ana" })).toBe("waiting on you or Kim Chen");
    expect(phrase({ actorIds: ["sam", "lee"] })).toBe("waiting on Sam Lee or Lee Park");
    // Where each must still decide, as under an `all` rule, "and".
    expect(phrase({ actorIds: ["sam", "lee"], pending: pendingOf({ all: true }, 0) })).toBe(
      "waiting on Sam Lee and Lee Park",
    );
    // Two of two still needed under `atLeast: 2` says "and", as the case page does.
    expect(phrase({ actorIds: ["sam", "lee"], pending: pendingOf({ atLeast: 2 }, 0) })).toBe(
      "waiting on Sam Lee and Lee Park",
    );
    // Two of three, plainly.
    expect(phrase({ actorIds: ["sam", "lee", "kim"], pending: pendingOf({ atLeast: 2 }, 0) })).toBe(
      "waiting on 2 of Sam Lee, Lee Park, and Kim Chen",
    );
    // One of two decided under `atLeast: 2`: one more settles it.
    expect(phrase({ actorIds: ["sam", "lee"], pending: pendingOf({ atLeast: 2 }, 1) })).toBe(
      "waiting on Sam Lee or Lee Park",
    );
    expect(phrase({ roles: ["Approver"] })).toBe("waiting on anyone with the Approver role");
    expect(phrase({ roles: ["Approver"], poolAsksReader: true, reader: "kim" })).toBe(
      "waiting on you or anyone else with the Approver role",
    );
    // A pool that asks no one, as the case page says of it.
    expect(phrase({})).toBe("no one is currently able to act on this");
    // Its deadline follows it on the row, a label with no full stop, and shorter on a phone.
    expect(dueText(at(0))).toBe("Due 1 May 2026");
    expect(dueShort(at(0), false, "UTC", at(9))).toBe("1 May");
    expect(dueShort(at(0), false, "UTC", new Date("2027-02-01T00:00:00Z"))).toBe("1 May 2026");
    // The same words as the case page's sentence for the same Actors.
    const approval = caseWith({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      decisions: [
        decision(3, "documents", "ana"),
        decision(4, "budget", "sam"),
        decision(5, "legal", "lee"),
      ],
      eligibility: { ...caseWith().eligibility, approval: ["kim", "sam"] },
    });
    const approvalFor = (reader: string) =>
      evaluate(approval, at(9), undefined, reader).requirements.find((r) => r.id === "approval");
    expect(approvalFor("sam")?.explanation).toBe(
      `${capitalize(phrase({ actorIds: ["kim", "sam"], reader: "sam" }))}.`,
    );
    const sentences = [
      phrase({ actorIds: ["kim", "ana"], reader: "ana" }),
      phrase({ actorIds: ["sam", "lee"] }),
      phrase({ roles: [name.role] }),
      phrase({ roles: [name.role], poolAsksReader: true, reader: "kim" }),
      phrase({}),
    ].map((p) => `${capitalize(p)}.`);
    expectWritten(sentences, [...sampleNames, ...Object.values(names.actors)]);
  });

  it("words a table cell's short waiting on from the row's own input", () => {
    const short = (fields: Partial<Parameters<typeof waitingOnShort>[0]>) =>
      waitingOnShort({
        actorIds: [],
        roles: [],
        poolAsksReader: false,
        actors: names.actors,
        ...fields,
      });
    expect(short({ actorIds: ["ana"], reader: "ana" })).toBe("You");
    expect(short({ actorIds: ["sam"] })).toBe("Sam Lee");
    expect(short({ actorIds: ["kim", "ana"], reader: "ana" })).toBe("You or Kim Chen");
    expect(short({ roles: ["Approver"] })).toBe("Approver role");
    expect(short({ roles: ["Finance", "Approver"] })).toBe("Approver or Finance role");
    expect(short({ roles: ["Approver"], poolAsksReader: true, reader: "kim" })).toBe(
      "You or the Approver role",
    );
    expect(short({ actorIds: ["sam", "lee", "kim"] })).toBe("Sam Lee or 2 others");
    // Where each must decide, "and", from the decisions it still needs, as the full sentence.
    expect(short({ actorIds: ["sam", "lee", "kim"], pending: pendingOf({ all: true }, 0) })).toBe(
      "Sam Lee and 2 others",
    );
    // A Role is never counted as one of the others.
    expect(
      short({ actorIds: ["sam"], roles: ["Approver"], poolAsksReader: true, reader: "kim" }),
    ).toBe("You, Sam Lee, or the Approver role");
    expect(short({ actorIds: ["sam", "lee", "kim"], roles: ["Approver"] })).toBe(
      "Sam Lee, 2 others, or the Approver role",
    );
    // Where any one's decision settles it, the people join with "or".
    expect(
      waitingOnShort(
        { actorIds: ["sam", "kim"], roles: [], poolAsksReader: false, actors: names.actors },
        "or",
      ),
    ).toBe("Sam Lee or Kim Chen");
    expect(short({})).toBe("No one");
  });

  it("words whom a remind reminded, a pool by its role and never its members", () => {
    const whom = [
      remindedWhom({ actor_ids: ["sam"], roles: ["Approver"] }, names.actors),
      remindedWhom({ actor_ids: [], roles: ["Approver"] }, names.actors),
      remindedWhom({ actor_ids: [], roles: ["Approver", "Finance"] }, names.actors),
      remindedWhom({ actor_ids: ["sam", "kim"], roles: [] }, names.actors, "kim"),
      // By name, whatever order the ids sort in.
      remindedWhom({ actor_ids: ["sam", "kim"], roles: [] }, names.actors),
    ].map((w) => `Riley reminded ${w} about Budget review.`);
    expect(whom).toEqual([
      "Riley reminded Sam Lee and the Approver role about Budget review.",
      "Riley reminded the Approver role about Budget review.",
      "Riley reminded the Approver and Finance roles about Budget review.",
      "Riley reminded you and Sam Lee about Budget review.",
      "Riley reminded Kim Chen and Sam Lee about Budget review.",
    ]);
    expectWritten(whom, [...sampleNames, ...Object.values(names.actors), "Riley", "Budget review"]);
  });

  it("names why no one can act, so a project admin knows what to fix", () => {
    const causes = [
      noOneAbleCause({ kind: "no_holder", role: "Program officer" }),
      noOneAbleCause({ kind: "starter_only", role: "Requester", starter: "Expense sync" }),
      noOneAbleCause({ kind: "barred", role: "Approver" }),
      noOneAbleCause({ kind: "barred", role: null }),
    ];
    expect(causes).toEqual([
      "No one holds the Program officer role.",
      "No one with the Requester role may read this case, which Expense sync started.",
      "Everyone asked with the Approver role has decided or is kept out by separation of duties.",
      "Everyone asked has decided or is kept out by separation of duties.",
    ]);
    expectWritten(causes, ["Program officer", "Requester", "Expense sync", "Approver"]);
    // Who may fix it, for a reader who may not, naming the project and the requirement.
    const who = whoMayReassign("Purchasing", "Site visit");
    expect(who).toBe("Someone who manages assignments in Purchasing can reassign Site visit.");
    expectWritten([who], ["Purchasing", "Site visit"]);
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  it("writes every history sentence by the rules", () => {
    const names: HistoryNames = {
      actors: { ana: name.actor, kim: "Kim Chen", system: "System" },
      requirements: { legal: name.requirement, budget: name.other, security: "Security Form" },
      milestones: { submitted: "Submitted", approved: name.milestone },
      attributes: { amount: name.attribute },
      outcomes: { d1: name.outcome },
      evidence: { e1: "Quote Document version 2" },
      values: {
        v1: { attribute: "amount", value: "25,000" },
        v2: { attribute: "amount", value: null },
      },
      processVersions: { pv2: "Purchase Process version 2" },
    };
    const base = { sequence: 2, at: "2026-05-01T09:00:00.000Z", by: "kim" };
    const changes: HistorySentenceEntry["detail"]["changes"] = [
      {
        kind: "returned",
        requirementId: "budget",
        byRequirementId: "legal",
        decisionId: "d1",
        ...base,
      },
      { kind: "added", requirementId: "security", byMigration: true, ...base },
      { kind: "removed", requirementId: "budget", byMigration: true, ...base },
      { kind: "migrated", requirementIds: ["legal"], byMigration: true, ...base },
      ...(["approved", "rejected", "closed"] as const).map((state) => ({
        kind: "ended" as const,
        state,
        ...base,
      })),
    ];
    const rendered: string[] = [];
    for (const command of historyCommands) {
      for (const channel of channels) {
        for (const variant of [0, 1]) {
          const entry: HistorySentenceEntry = {
            command,
            process_version_id: variant ? "pv2" : "pv9",
            requirement_id: variant ? "legal" : null,
            decision_id: variant ? "d1" : null,
            attribute_value_id: variant ? "v1" : "v2",
            actor_id: variant ? "kim" : "ghost",
            authority: "route",
            on_behalf_of_actor_id: variant ? "ana" : null,
            channel,
            reason: variant ? "Covered by the agreement" : null,
            milestones_before: ["submitted", "approved"],
            milestones_after: variant ? ["submitted"] : [],
            open_requirements_after: variant ? [name.requirement] : [],
            milestone_names_after: variant ? ["Submitted"] : [],
            evidence_ids: variant ? ["e1"] : [],
            detail: {
              changes,
              changed_attributes: variant ? ["amount"] : [],
              reassignment: { actor_ids: variant ? ["ana", "kim"] : null },
              opened: [{ requirement_id: "legal", at: at(1).toISOString() }],
            },
          };
          rendered.push(
            historySentence(entry, names),
            historySentence(entry, names, "kim"),
            historyStateSentence(entry, names),
          );
          // The single audit watch's start (2): a timer's, on the System's own channel.
          if (command === "start_case" && channel === "system" && !variant)
            rendered.push(
              historySentence({ ...entry, actor_id: "system", detail: { changes: [] } }, names),
            );
        }
      }
    }
    expect(rendered).toContain("System started the case.");
    // The `opens` timer's re-evaluation records the opening (2).
    expect(rendered).toContainEqual(expect.stringMatching(`^${names.requirements.legal} opened. `));
    expectWritten(rendered, [
      ...sampleNames,
      ...Object.values(names.requirements),
      ...Object.values(names.evidence),
      ...Object.values(names.processVersions),
      "Kim Chen",
      "System",
      "Submitted",
      "Someone",
      "You",
    ]);
  });

  it("words a requirement no one is able to act on one way everywhere, and says when nothing changes", () => {
    const [documents] = purchaseRequest.requirements as [Requirement];
    const alone = caseWith({
      definition: {
        ...purchaseRequest,
        requirements: [documents],
        stages: [],
        milestones: [
          { id: "approved", name: "Approved", requires: ["documents"], final: "approved" },
        ],
      },
      eligibility: { documents: [] },
    });
    const e = evaluate(alone, at(9));
    const pool = evaluate(
      caseWith({ eligibility: { ...caseWith().eligibility, documents: [] } }),
      at(9),
    );
    const sentences = [
      e.headline ?? "",
      ...e.blockers,
      pool.blockers[0] ?? "",
      ...difference(e, e).sentences,
    ];
    expect(sentences).toEqual([
      "No one is currently able to act on Quote.",
      "The Approved milestone waits for Quote, which no one is currently able to act on.",
      "No one is currently able to act on Quote.",
      "Nothing about this case changes.",
    ]);
    expect(e.requirements[0]?.explanation).toMatch(/^No one is currently able to act on this\./);
    expectWritten(sentences, stateNames(caseWith()));
    // The start and standing lines the emailed pages and the Audit package print.
    const lines = [
      startSentence({ ana: name.actor }, "ana", at(1)),
      startSentence({}, "ghost", at(1)),
      startSentence({ system: "System" }, "system", new Date("2027-07-01T06:31:00Z")),
      yearNotStarted("Ferncliff Housing Alliance", new Date("2027-06-30T00:00:00Z")),
      yearNotStarted(
        "Ferncliff Housing Alliance",
        new Date("2027-06-30T00:00:00Z"),
        refusals.intakeCheckRequired().message,
      ),
      yearNotStarted(null, new Date("2027-06-30T00:00:00Z")),
      slugLacked("Audit year", "fac_report_id"),
      slugLacked(undefined, "party"),
      watchStopped("Audit year"),
      openSentence([name.requirement, name.other]),
      openSentence([]),
      standingSentence([name.other], [name.requirement, name.other]),
      standingSentence([name.other, name.milestone], []),
      standingSentence([], []),
    ];
    expect(lines).toEqual([
      `Started by ${name.actor} on 1 May 2026.`,
      "Started by someone on 1 May 2026.",
      "Started by System on 1 July 2027.",
      "No subaward of Ferncliff Housing Alliance in this project covers the year ending 30 June 2027, so its audit year was not started.",
      "The audit year of Ferncliff Housing Alliance ending 30 June 2027 was not started: Only a person can start a case of this process, since its intake form has a check set to require.",
      "No subaward of a subrecipient in this project covers the year ending 30 June 2027, so its audit year was not started.",
      "Audit year needs an attribute with the slug fac_report_id.",
      "Subaward needs an attribute with the slug party.",
      "Audit year was archived, so the audit watch starts no audit year until it is restored. Restore it, or turn the watch's starts off.",
      `Open: ${name.requirement} and ${name.other}.`,
      "Nothing open.",
      `Active stage: ${name.other}. Open: ${name.other} and ${name.requirement}.`,
      `Active stages: ${name.other} and ${name.milestone}. Nothing open.`,
      "No active stage. Nothing open.",
    ]);
    expectWritten(lines, [...sampleNames, "System", "Ferncliff Housing Alliance", "Audit year"]);
  });

  it("opens each notice of an open assignment by its kind, by the rules", () => {
    const of = { requirement: name.requirement, caseNumber: 12 };
    const returned = { byName: name.actor, fromName: name.other };
    const leads = [
      ...noticeLead("assigned", of),
      ...noticeLead("reassigned", of),
      ...noticeLead("overdue", of),
      ...noticeLead("resent", of),
      ...noticeLead("returned", {
        ...of,
        returned: { ...returned, rationale: "Get a second quote" },
      }),
      ...noticeLead("returned", { ...of, returned }),
      ...noticeLead("returned", of),
      ...noticeLead("reminder", of),
      ...noticeLead("reminder", { ...of, remindedBy: name.actor }),
      inboxReason("reminder", { requirement: name.requirement }),
      inboxReason("reminder", { requirement: name.requirement, by: name.actor, manual: true }),
    ];
    expect(leads).toEqual([
      `${name.requirement} is waiting on you.`,
      `${name.requirement} was reassigned to you.`,
      `${name.requirement} is overdue.`,
      `Here is a new link for ${name.requirement}.`,
      `${name.actor} returned Case 12 to you from ${name.other}: Get a second quote.`,
      `${name.requirement} is open again.`,
      `${name.actor} returned Case 12 to you from ${name.other}.`,
      `${name.requirement} is open again.`,
      `${name.requirement} is open again.`,
      `${name.requirement} is still waiting on you.`,
      `${name.actor} asked you to look at ${name.requirement} on Case 12.`,
      `Reminder: ${name.requirement} was waiting on you.`,
      `${name.actor} asked you to look at ${name.requirement}.`,
    ]);
    expectWritten(leads, sampleNames);
  });

  it("heads a decision's conditions with one line, by the rules", () => {
    const line = (met: boolean) => ({ kind: "evidence" as const, met, sentence: "Sentinel." });
    const summaries = [
      withSummary([line(true), line(true)]).checklistSummary,
      withSummary([line(false), line(true)]).checklistSummary,
      withSummary([line(false), line(false)]).checklistSummary,
    ];
    expect(summaries).toEqual([
      "Ready to decide.",
      "1 thing to look at before you decide.",
      "2 things to look at before you decide.",
    ]);
    expect(withSummary([])).toEqual({ checklist: [] });
    expectWritten(summaries as string[], sampleNames);
  });

  it("names each delivery failure and says what to do, by the rules", () => {
    const failures = ["bounced", "blocked", "complained", "unopened"] as const;
    const sentences = failures.map((f) => deliveryFailure.sentence(f, name.actor));
    expect(sentences).toEqual([
      `${name.actor}'s notice bounced.`,
      `${name.actor}'s notice was blocked.`,
      `${name.actor} marked their notice as spam.`,
      `${name.actor} has not opened their notice, and its link expired.`,
    ]);
    expect(deliveryFailure.sentence("bounced", name.actor, "ada@example.com")).toBe(
      `${name.actor}'s notice to ada@example.com bounced.`,
    );
    // What to do is worded for the reader: only those who may reassign are told to, and to send
    // it again; a complaint is never sent to again.
    const managers = failures.map((f) => deliveryFailure.next(f, name.requirement, true));
    expect(managers).toEqual([
      `Check the address with them and send it again, or reassign ${name.requirement}.`,
      `Check the address with them and send it again, or reassign ${name.requirement}.`,
      `Ask them another way, or reassign ${name.requirement}.`,
      `Remind them another way, send it again, or reassign ${name.requirement}.`,
    ]);
    const requesters = failures.map((f) => deliveryFailure.next(f, name.requirement, false));
    expect(requesters).toEqual([
      `Check the address with them, or ask an admin to send it again or reassign ${name.requirement}.`,
      `Check the address with them, or ask an admin to send it again or reassign ${name.requirement}.`,
      `Ask them another way, or ask an admin to reassign ${name.requirement}.`,
      `Remind them another way, or ask an admin to send it again or reassign ${name.requirement}.`,
    ]);
    // An address that still bounces is never sent to unchanged (AWS's guidance on hard bounces): a
    // member's comes from their invitation, a party's is corrected first (wave 5 fix phase, P-D2).
    expect(deliveryFailure.next("bounced", name.requirement, true, "invite")).toBe(
      `Check the address with them and invite them at the right one, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("blocked", name.requirement, false, "invite")).toBe(
      `Check the address with them, or ask an admin to reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, true, "correct")).toBe(
      `Check the address with them, correct it, and send it again, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, false, "correct")).toBe(
      `Check the address with them, or ask an admin to correct it and send it again or reassign ${name.requirement}.`,
    );
    // A soft bounce (a full mailbox) leaves the address good: it says so, and asks to send it again
    // later, as SES retries one before it reports it (wave 5 fix phase).
    expect(deliveryFailure.sentence("bounced", name.actor, "ada@example.com", false)).toBe(
      `${name.actor}'s notice to ada@example.com could not be delivered for now.`,
    );
    expect(deliveryFailure.next("bounced", name.requirement, true, "later")).toBe(
      `Send it again later, or reassign ${name.requirement}.`,
    );
    expect(deliveryFailure.next("blocked", name.requirement, false, "later")).toBe(
      `Remind them another way, or ask an admin to send it again later or reassign ${name.requirement}.`,
    );
    // Neither changes what a complaint or an unopened link asks.
    expect(deliveryFailure.next("unopened", name.requirement, true, "invite")).toBe(managers[3]);
    expect(deliveryFailure.next("complained", name.requirement, false, "correct")).toBe(
      requesters[2],
    );
    const titles = failures.map((f) => deliveryFailure.title(f, name.requirement, name.actor));
    expect(titles).toEqual([
      ...Array(3).fill(`Delivery failed: ${name.requirement}, ${name.actor}`),
      `Notice not opened: ${name.requirement}, ${name.actor}`,
    ]);
    expectWritten([...sentences, ...managers, ...requesters], sampleNames);
  });

  it("names a case and writes what a comment's and a failed job's notices say, by the rules", () => {
    const started = startSentence({ x: name.actor }, "x", new Date("2026-06-01T12:00:00Z"));
    const sentences = [
      caseStarted(name.project, 12, started),
      commentNotice.lead("mentioned", name.actor, 12),
      commentNotice.lead("replied", name.actor, 12),
      commentNotice.lead("commented", name.actor, 12),
      commentNotice.summaryLine("mentioned", name.actor, "Check the quote."),
      jobFailure.sentence(`track the deadline for ${name.requirement}`, 1),
      jobFailure.sentence(`track the deadline for ${name.requirement}`, 5),
      asOfBeforeStart(new Date("2026-06-01T14:05:00Z")),
      asOfBeforeStart(new Date("2026-06-01T14:05:00Z"), 4),
      earlierComments(1),
      earlierComments(1204),
      stillNeeded(["Quote"]),
      stillNeeded(["Quote", "Justification"]),
      ...noticeLead("returned", {
        requirement: name.requirement,
        caseNumber: 12,
        returned: { byName: name.actor },
      }),
    ];
    expect(sentences).toEqual([
      `${name.project}, Case 12. Started by ${name.actor} on 1 June 2026.`,
      `${name.actor} mentioned you on Case 12.`,
      `${name.actor} replied to your comment on Case 12.`,
      `${name.actor} commented on Case 12.`,
      `${name.actor} mentioned you: Check the quote.`,
      `OfRecord could not track the deadline for ${name.requirement} after 1 try.`,
      `OfRecord could not track the deadline for ${name.requirement} after 5 tries.`,
      "Choose a time after the case started on 1 June 2026, 14:05:00 UTC.",
      "Choose a time after Case 4 started on 1 June 2026, 14:05:00 UTC.",
      "1 earlier comment is not shown.",
      "1,204 earlier comments are not shown.",
      "Add what is still needed: Quote.",
      "Add what is still needed: Quote and Justification.",
      `${name.actor} returned Case 12 to you from a step no longer on the case.`,
      `${name.requirement} is open again.`,
    ]);
    expectWritten(sentences, [...sampleNames, "OfRecord"]);
    expect([
      caseLine(name.project, 12),
      caseSubject(name.project, 12),
      jobFailure.name("Source watch"),
      jobFailure.name("Processing", "quote.pdf"),
      memberSubject({
        ask: "approval",
        title: "Pinecrest Furniture",
        processName: name.project,
        caseNumber: 12,
        fact: "11,240.00 USD",
      }),
      memberSubject({ ask: "returned", title: null, processName: name.project, caseNumber: 12 }),
      memberSubject({
        title: `${"家".repeat(58)}👩‍👩‍👧😀😀`,
        processName: name.project,
        caseNumber: 12,
      }),
      memberSubject({
        title: "Desks\r\nBcc: x",
        processName: name.project,
        caseNumber: 12,
        fact: "a".repeat(50),
      }),
    ]).toEqual([
      `${name.project}, Case 12`,
      `${name.project} (Case 12)`,
      "Source watch failed",
      "Processing failed: quote.pdf",
      "Approve: Pinecrest Furniture, 11,240.00 USD",
      `Returned: ${name.project} (Case 12)`,
      `${"家".repeat(58)}👩‍👩‍👧…`,
      `Desks Bcc: x, ${"a".repeat(39)}…`,
    ]);
  });

  it("words each inbox row's reason by its kind, by the rules", () => {
    const by = name.actor;
    const reasons = [
      inboxReason("assigned", { requirement: name.requirement }),
      inboxReason("assigned", { requirement: name.requirement, escalated: true }),
      inboxReason("reassigned", { by, requirement: name.requirement }),
      inboxReason("returned", { by, fromName: name.other, excerpt: "We need a second quote" }),
      inboxReason("returned", { by }),
      inboxReason("overdue", { requirement: name.requirement }),
      inboxReason("reminder", { requirement: name.requirement }),
      inboxReason("due_soon", { requirement: name.requirement }),
      inboxReason("assigned", { requirement: name.requirement, fallback: true }),
      inboxReason("mentioned", { by, excerpt: "can you check the quote?" }),
      inboxReason("mentioned", { by, excerpt: "the vendor sent a long note about…" }),
      inboxReason("replied", { by, excerpt: "Done" }),
      inboxReason("commented", { by }),
      inboxReason("decided", { by, outcome: "Approve", requirement: name.requirement }),
      inboxReason("decided", {}),
      inboxReason("job_failed", { what: "track the deadline for Budget review" }),
      inboxReason("checks_ceiling_raised", { ceiling: "decide" }),
      inboxReason("view_matched", { what: name.other }),
      inboxReason("export_ready", { what: `${name.other} (12,340 cases)` }),
      inboxReason("export_ready", { what: `everything ${name.other} holds` }),
      inboxReason("export_ready", { what: `the audit log of ${name.other}` }),
      inboxReason("export_ready", {
        what: `${name.other} (12,355 cases, 12,340 when you asked)`,
        readAt: new Date("2026-10-27T14:05:07Z"),
      }),
      inboxReason("import_done", { what: `${name.other}.csv is done: 300 created · 2 skipped` }),
    ];
    expect(reasons).toEqual([
      `${name.requirement} was assigned to you.`,
      `${name.requirement} was escalated to you after its deadline.`,
      `${by} reassigned ${name.requirement} to you.`,
      `${by} returned it to you from ${name.other}: We need a second quote.`,
      `${by} returned it to you.`,
      `${name.requirement} passed its deadline.`,
      `Reminder: ${name.requirement} was waiting on you.`,
      `Reminder: ${name.requirement}'s deadline was near.`,
      `${name.requirement} was assigned to you, since no one else may decide it.`,
      `${by} mentioned you: can you check the quote?`,
      `${by} mentioned you: the vendor sent a long note about…`,
      `${by} replied to your comment: Done.`,
      `${by} commented.`,
      `${by} chose Approve on ${name.requirement}.`,
      "Someone chose an outcome on a step.",
      "OfRecord could not track the deadline for Budget review.",
      "Checks are now allowed up to decide.",
      `Now matches ${name.other}.`,
      `Your export of ${name.other} (12,340 cases) is ready.`,
      `Your export of everything ${name.other} holds is ready.`,
      `Your export of the audit log of ${name.other} is ready.`,
      `Your export of ${name.other} (12,355 cases, 12,340 when you asked) is ready, the list as it stood at 27 October 2026, 14:05:07 UTC.`,
      `Your import of ${name.other}.csv is done: 300 created · 2 skipped.`,
    ]);
    // A quote that ends its own way, cut short or asking, keeps its ending.
    expectWritten(
      reasons.filter((r) => r.endsWith(".")),
      sampleNames,
    );
  });

  it("says which checks a migration and a saved version add, remove, and change, by the rules", () => {
    const named = (...ids: string[]) => ids.map((id) => check(id, `${id} Record Check`));
    const migrate = (from: Check[], to: Check[], onto = "documents") => {
      const p = preview(
        caseWith({ definition: withChecks({ requirements: { documents: from } }) }),
        { command: "migrate-case", definition: withChecks({ requirements: { [onto]: to } }) },
        actors.kim,
        at(9),
      );
      return p.ok ? p.difference.sentences : [];
    };
    const sentences = [
      migrate(named("Alpha", "Beta"), [
        check("Alpha", "Alpha Record Check", { setting: "require" }),
        ...named("Gamma", "Delta"),
      ]),
      migrate(named("Alpha"), named("Alpha", "Beta")),
      migrate(named("Alpha", "Beta", "Gamma"), [
        ...named("Alpha"),
        check("Beta", "Beta Record Check", { question: "Is it signed?" }),
      ]),
      // A check moved to another requirement as it was reads and runs elsewhere, so it changes.
      migrate(named("Alpha"), named("Alpha"), "budget"),
    ];
    expect(sentences).toEqual([
      [
        "Nothing about this case changes.",
        "This adds the checks Gamma Record Check and Delta Record Check.",
        "This removes the check Beta Record Check.",
        "This changes the check Alpha Record Check.",
      ],
      ["Nothing about this case changes.", "This adds the check Beta Record Check."],
      [
        "Nothing about this case changes.",
        "This removes the check Gamma Record Check.",
        "This changes the check Beta Record Check.",
      ],
      ["Nothing about this case changes.", "This changes the check Alpha Record Check."],
    ]);
    expectWritten(sentences.flat(), [
      "Alpha Record Check",
      "Beta Record Check",
      "Gamma Record Check",
      "Delta Record Check",
    ]);
    // A saved version's changes give a setting moved alone its own sentence; the preview does not.
    const version = definitionChanges(
      withChecks({ requirements: { documents: named("Alpha", "Beta") } }),
      withChecks({
        requirements: {
          documents: [
            check("Alpha", "Alpha Record Check", { setting: "require" }),
            check("Beta", "Beta Record Check", { setting: "decide", question: "Is it signed?" }),
          ],
        },
      }),
      references,
    );
    expect(version).toEqual([
      "This changes the check Beta Record Check.",
      "Alpha Record Check moves from advise to require.",
    ]);
    expectWritten(version, ["Alpha Record Check", "Beta Record Check"]);
  });

  it("writes every check run sentence by the rules", () => {
    const run = (patch: Partial<StoredRun> = {}): StoredRun => ({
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
      run({ result: "unavailable", unavailableReason: "model_error", settingInForce });
    const runs = [
      run(),
      run({ advice: "Add the signed quote." }),
      run({ steering: true, cut: true }),
      run({ steering: true, document: undefined }),
      run({ compared: { ...compared, outcome: false } }),
      run({ compared: { ...compared, parsed: null, outcome: null } }),
      run({ result: "clear" }),
      run({ result: "unsure" }),
      run({ result: "concern", confidence: null }),
      run({ result: "unavailable", unavailableReason: "no_text" }),
      away("advise"),
      away("require"),
      run({ override: { person: name.actor, reasonKind: "other", reason: "Trades as Acme." } }),
      run({
        result: "unavailable",
        unavailableReason: "timeout",
        settingInForce: "require",
        override: { person: name.actor, reasonKind: "fix_later", reason: null },
      }),
    ];
    const sentences = [
      ...runs.flatMap((r) => [requesterSentence(r), ...reviewerSentences(r)]),
      requesterSummary(runs),
      requesterSummary(runs.slice(0, 1)),
      requesterSummary([]),
      CHECK_ADVICE,
      trackRecordSentence({ hits: 0, scored: 0 }),
      trackRecordSentence({ hits: 4, scored: 5 }),
      provingSentence(60),
      unavailableSentence(),
      checkedFor([name.check, name.check]),
      ...runs.map(heldPrompt),
      ...runs.map(heldSentence),
      overrideConfirmation([
        { name: name.check, reasonKind: "check_wrong" },
        { name: name.check, reasonKind: "other", reason: "Trades as Acme." },
      ]),
      ...[1, 2].map((n) =>
        checkDecidedSentence({
          requirement: name.requirement,
          outcome: name.outcome,
          checks: Array.from({ length: n }, () => ({ name: name.check, confidence: 0.9 })),
        }),
      ),
      ...[
        { ran: false, sampled: false },
        { ran: true, sampled: false },
        { ran: true, sampled: true },
      ].map(checkDecideNote),
    ].filter((s): s is string => s !== null);
    // The reviewer reads at least one sentence of every run, beside the summaries and the advice.
    expect(sentences.length).toBeGreaterThan(runs.length + 4);
    expectWritten(sentences, sampleNames);
  });

  it("writes every sentence of a return's asks by the rules", () => {
    const texts = [
      askText({ document: "Quote", bound: true }),
      askText({ document: "Signed quote", bound: false }),
      askText({ field: name.field, filled: true }),
      askText({ check: name.check }),
      askText({ check: name.check, advice: "Name the vendor as on the quote." }),
    ];
    const askRun = (result: StoredRun["result"], answered: boolean, other: boolean): StoredRun => ({
      override: { person: name.actor, reasonKind: "other", reason: "Signed on paper." },
      name: texts[0] as string,
      settingInForce: "require",
      result,
      unavailableReason: null,
      confidence: 0.9,
      steering: false,
      cut: false,
      ask: {
        text: texts[0] as string,
        suggestion: false,
        answered,
        kind: other ? "other" : "document",
      },
    });
    const runs = [
      askRun("clear", true, false),
      askRun("concern", true, false),
      askRun("concern", false, false),
      askRun("unsure", true, true),
      askRun("unavailable", false, true),
    ];
    const sentences = [
      ...texts,
      ASKS_LINE,
      ASKS_UNAVAILABLE,
      returnedLead(name.actor, false, 3),
      returnedLead(name.actor, true, 1),
      ...(["done", "to_do", "doubt", "judge"] as const).flatMap((s) =>
        texts.map((t) => askStandingSentence(s, t)),
      ),
      ...runs.flatMap((r) => [requesterSentence(r), ...reviewerSentences(r), heldSentence(r)]),
      overrideConfirmation([
        { name: "ask:document:quote", ask: texts[0], reasonKind: "other", reason: "Signed." },
      ]),
      ...[
        [3, 3],
        [1, 3],
        [1, 1],
        [0, 1],
      ].flatMap(([m, n]) =>
        [true, false].map((you) => askTally(name.actor, you, m as number, n as number)),
      ),
    ].filter((s): s is string => s !== null);
    expectWritten(sentences, [...sampleNames, "Vendor"]);
  });

  it("says a reconfirmation reconfirmed the decision, not that it chose an Outcome", () => {
    const budget = decision(4, "budget", "sam");
    const d = reconfirmation(5, budget.id, "budget", "sam");
    const names = { sam: name.actor };
    expect(decisionSentence(names, d, "sam")).toBe("You reconfirmed the decision on 1 May 2026.");
    expect(decisionSentence(names, d)).toBe(
      `${name.actor} reconfirmed the decision on 1 May 2026.`,
    );
    expect(decisionSentence(names, budget, "sam")).toBe("You chose Approve on 1 May 2026.");
  });

  it("says what a form version changes by the rules (wave 7, AU-10)", () => {
    const field = (over: object) => ({ slug: "f", label: name.field, type: "text", ...over });
    const choice = (labels: string[]) => ({
      type: "select",
      options: labels.map((label, i) => ({ id: `o${i}`, label })),
    });
    const before = {
      schemaVersion: 1 as const,
      fields: [
        field({ required: true, attribute: "a", description: "Help." }),
        field({ slug: "g", label: name.check, ...choice([name.outcome, name.role]) }),
        field({ slug: "h", label: name.milestone }),
      ],
    } as FormSchema;
    const after = {
      schemaVersion: 1 as const,
      fields: [
        field({ slug: "g", label: name.check, ...choice([name.outcome, name.policy]) }),
        field({ label: name.requirement, type: "number", attribute: "b" }),
        field({ slug: "n", label: name.other, ...choice([name.project]), required: true }),
      ],
    } as FormSchema;
    const attributes = { a: name.attribute, b: name.actor };
    expectWritten(
      [
        ...formChanges(null, before, attributes),
        ...formChanges(before, after, attributes),
        ...formChanges(after, before, attributes),
        // An option renamed and options reordered, matched by id (review S1).
        ...formChanges(
          after,
          {
            ...after,
            fields: after.fields.map((f) =>
              f.options ? { ...f, options: [...f.options].reverse() } : f,
            ),
          },
          attributes,
        ),
      ],
      sampleNames,
    );
  });

  it("says a reopened case, a form a requirement asks for, and who may add one, by the rules", () => {
    const form = { slug: "vendor-questionnaire", name: name.form, fields: [] };
    const asking = withRequirement("legal", {
      requires: { forms: [form.slug] },
      discretionary: true,
      plannableBy: [name.role, "Requester"],
    });
    const refs = { ...references, formFields: [form] };
    const [sentence] = Object.values(definitionSentences(asking, refs).requirements).slice(2);
    const changes = [
      ...definitionChanges(purchaseRequest, asking, refs),
      ...definitionChanges(asking, purchaseRequest, refs),
    ];
    const state = caseWith({
      definition: asking,
      names: { ...names, forms: { [form.slug]: name.form } },
    });
    const added = run(
      state,
      { command: "add-requirement", requirementId: "legal", reason: "Large." },
      actors.kim,
      at(2),
    );
    if (!added.ok) throw new Error(added.refusal.message);
    const missing = evaluate(added.state, at(2)).requirements.find((r) => r.id === "legal")
      ?.evidence.missing;
    const closed = run(caseWith(), { command: "close-case", reason: "Paused." }, actors.kim, at(2));
    if (!closed.ok) throw new Error(closed.refusal.message);
    const reopened = run(
      closed.state,
      { command: "reopen-case", reason: "Resumed.", changedAttributes: [] },
      actors.kim,
      at(3),
    );
    if (!reopened.ok) throw new Error(reopened.refusal.message);
    const entry: HistorySentenceEntry = {
      command: "reopen_case",
      process_version_id: "pv1",
      requirement_id: null,
      decision_id: null,
      attribute_value_id: null,
      actor_id: "kim",
      authority: "route",
      on_behalf_of_actor_id: null,
      channel: "web",
      reason: "Resumed",
      milestones_before: [],
      milestones_after: [],
      open_requirements_after: [],
      milestone_names_after: [],
      evidence_ids: [],
      detail: { changes: reopened.entry.detail.changes, changed_attributes: ["amount"] },
    };
    const historyNames: HistoryNames = {
      actors: { kim: name.actor },
      attributes: { amount: name.attribute },
      requirements: {},
      milestones: {},
      outcomes: {},
      evidence: {},
      values: {},
      processVersions: {},
    };
    const rendered = [
      sentence as string,
      ...changes,
      ...(missing ?? []),
      ...reopened.difference.sentences,
      `Reopening Case 4 ${consequence(closed.after, reopened.after, { caseName: "Case 4" })}`,
      historySentence(entry, historyNames),
    ];
    expect(rendered).toEqual([
      `Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, asking for the ${name.form} response, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory, added only when needed, also by anyone with the ${name.role} or Requester role.`,
      `Legal review now asks for the ${name.form} response.`,
      "Legal review is now added only when needed.",
      `Legal review may now be added by anyone with the ${name.role} or Requester role.`,
      `Legal review no longer asks for the ${name.form} response.`,
      "Legal review is no longer added only when needed.",
      `Legal review may no longer be added by anyone with the ${name.role} or Requester role.`,
      `The ${name.form} response is missing.`,
      "This reopens the case.",
      "Reopening Case 4 returns it to active. Waiting on Ana Ruiz for Quote.",
      `${name.actor} reopened the case: Resumed. ${name.attribute} changed while the case was ended.`,
    ]);
    expectWritten(rendered, [...sampleNames, ...definitionNames(asking), "Procurement policy"]);
  });

  it("writes the sentences of deadlines from a fact and of escalation by the rules", () => {
    const fact = { slug: "accepted", name: name.attribute, type: "date" as const };
    const refs = {
      ...references,
      roles: [...references.roles, name.role],
      attributes: [...references.attributes, fact],
    };
    const due = (patch: Partial<Requirement>) =>
      withRequirement("budget", { deadlineHours: undefined, ...patch });
    const fromFact = due({
      deadlineFrom: { fact: "accepted", months: 6, days: 1 },
      escalation: { afterHours: 48, to: { role: name.role } },
    });
    const definition = definitionSentences(fromFact, refs).requirements.budget as string;
    const changes = [
      ...definitionChanges(purchaseRequest, fromFact, refs),
      ...definitionChanges(fromFact, purchaseRequest, refs),
      ...definitionChanges(fromFact, due({ deadlineFrom: { fact: "accepted", days: 3 } }), refs),
    ];
    const s = caseWith({
      definition: fromFact,
      facts: { amount: 30000, accepted: "2026-03-31" },
      names: { ...names, attributes: { ...names.attributes, accepted: name.attribute } },
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      escalationEligibility: { budget: ["lee"] },
      lastSequence: 3,
    });
    const budgetOf = (state: CaseState, when: Date) =>
      evaluate(state, when, actors.lee, "lee").requirements.find((r) => r.id === "budget");
    const unset = { ...s, facts: { ...s.facts, accepted: null } };
    const escalated = budgetOf(s, new Date("2026-10-05T00:00:00Z"));
    const evaluated = [
      budgetOf(s, at(2))?.dueSentence,
      escalated?.dueSentence,
      escalated?.whyYouMayAct,
      budgetOf(unset, at(2))?.dueSentence,
    ];
    const entry = (deadlines: NonNullable<HistorySentenceEntry["detail"]["deadlines"]>) =>
      historySentence(
        {
          command: "reevaluate",
          process_version_id: "pv1",
          requirement_id: null,
          decision_id: null,
          attribute_value_id: null,
          actor_id: "system",
          authority: "system",
          on_behalf_of_actor_id: null,
          channel: "system",
          reason: null,
          milestones_before: [],
          milestones_after: [],
          open_requirements_after: [],
          milestone_names_after: [],
          evidence_ids: [],
          detail: { changes: [], changed_attributes: ["accepted"], deadlines },
        },
        {
          actors: {},
          requirements: { budget: name.requirement },
          milestones: {},
          attributes: { accepted: name.attribute },
          outcomes: {},
          evidence: {},
          values: {},
          processVersions: {},
        },
      );
    const was = { due_at: "2026-09-01T00:00:00.000Z", due_on: "2026-08-31" };
    const history = [
      entry([
        { requirement_id: "budget", due_at: "2026-10-01T00:00:00.000Z", due_on: "2026-09-30", was },
      ]),
      entry([{ requirement_id: "budget", due_at: null, was }]),
      entry([
        { requirement_id: "budget", due_at: "2026-05-04T10:00:00.000Z", was: { due_at: null } },
      ]),
    ];
    const sentences = [
      definition,
      ...changes,
      ...(evaluated as string[]),
      ...history,
      ...noticeLead("assigned", { requirement: name.requirement, caseNumber: 4, escalated: true }),
    ];
    expect(sentences).toEqual([
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due 6 months and 1 day after ${name.attribute}, escalated to anyone with the ${name.role} role 2 days after it is overdue.`,
      `Budget review is now due 6 months and 1 day after ${name.attribute}, not within 72 hours.`,
      `Budget review is now escalated to anyone with the ${name.role} role 2 days after it is overdue.`,
      `Budget review is now due within 72 hours, not 6 months and 1 day after ${name.attribute}.`,
      "Budget review no longer escalates.",
      `Budget review is now due 3 days after ${name.attribute}, not 6 months and 1 day after ${name.attribute}.`,
      "Budget review no longer escalates.",
      `It is due on 1 October 2026, 6 months and 1 day after ${name.attribute} (31 March 2026).`,
      `It was due on 1 October 2026, 6 months and 1 day after ${name.attribute} (31 March 2026).`,
      "This step was escalated to you on 4 October 2026.",
      `It has no deadline until ${name.attribute} is set.`,
      `The steps were rechecked after ${name.attribute} changed. ${name.requirement} is now due on 30 September 2026, not 31 August 2026.`,
      `The steps were rechecked after ${name.attribute} changed. ${name.requirement} no longer has a deadline.`,
      `The steps were rechecked after ${name.attribute} changed. ${name.requirement} is now due on 4 May 2026, 10:00 UTC.`,
      `${name.requirement} is overdue and was escalated to you.`,
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      "Budget review",
      "Quote",
      "Procurement policy",
      "Finance",
    ]);
  });
  it("writes the sentences of an opening day and of Disable's confirmation by the rules (2)", () => {
    const fact = { slug: "accepted", name: name.attribute, type: "date" as const };
    const refs = { ...references, attributes: [...references.attributes, fact] };
    const opening = withRequirement("budget", {
      opensFrom: { fact: "accepted", months: 6 },
      deadlineHours: undefined,
      deadlineFrom: { fact: "accepted", months: 7 },
    });
    const s = caseWith({
      definition: opening,
      facts: { amount: 30000, accepted: "2026-03-31" },
      names: { ...names, attributes: { ...names.attributes, accepted: name.attribute } },
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      lastSequence: 3,
      openedAt: { documents: at(1) },
    });
    const onDay = withRequirement("budget", { opensFrom: { fact: "accepted" } });
    const budget = evaluate(s, at(4), actors.sam, "sam").requirements.find(
      (r) => r.id === "budget",
    );
    const sentences = [
      definitionSentences(opening, refs).requirements.budget as string,
      ...definitionChanges(purchaseRequest, opening, refs),
      ...definitionChanges(opening, purchaseRequest, refs),
      definitionSentences(onDay, refs).requirements.budget as string,
      ...definitionChanges(purchaseRequest, onDay, refs),
      budget?.explanation as string,
      asks(s, at(4), actors.sam).get("budget")?.ask as string,
      disableConfirmation("Dana Reyes", 2, 2),
      disableConfirmation("Dana Reyes", 1, 1),
      disableConfirmation("Dana Reyes", 3, 1),
      disableConfirmation("Dana Reyes", 2, 0),
      disableConfirmation("Dana Reyes", 0, 0),
      removeConfirmation("Riley Requester", {
        open_cases: 3,
        unasked_cases: 1,
        webhooks: 0,
        chat_accounts: 0,
      }),
      removeConfirmation("Riley Requester", {
        open_cases: 1,
        unasked_cases: 0,
        webhooks: 2,
        chat_accounts: 1,
      }),
      removeConfirmation("Riley Requester", {
        open_cases: 0,
        unasked_cases: 0,
        webhooks: 1,
        chat_accounts: 2,
      }),
    ];
    expect(budget?.status).toBe("blocked");
    expect(sentences).toEqual([
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, opening 6 months after ${name.attribute}, due 7 months after ${name.attribute}.`,
      `Budget review is now due 7 months after ${name.attribute}, not within 72 hours.`,
      `Budget review now opens 6 months after ${name.attribute}.`,
      `Budget review is now due within 72 hours, not 7 months after ${name.attribute}.`,
      "Budget review no longer waits for an opening day.",
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, opening on ${name.attribute}, due within 72 hours.`,
      `Budget review now opens on ${name.attribute}.`,
      "Budget review waits for 30 September 2026.",
      "Budget review waits for 30 September 2026.",
      "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them wait on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and the open case that asks them waits on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and 1 of the 3 open cases that ask them waits on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them still ask someone else.",
      "Disable Dana Reyes. Their links stop working, and no open case asks them.",
      "Riley Requester can no longer sign in, and 1 of the 3 open cases waiting on them waits on no one until someone else holds the role.",
      "Riley Requester can no longer sign in, and the open case waiting on them still waits on someone else. Their 2 webhooks stop. Their chat account stops deciding for them.",
      "Riley Requester can no longer sign in, and no open case waits on them. Their webhook stops. Their chat accounts stop deciding for them.",
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      "Budget review",
      "Quote",
      "Procurement policy",
      "Finance",
      "Dana Reyes",
    ]);
  });

  it("writes the sentences of composed applicability, ranges, dates, and rule tables by the rules", () => {
    const table = "Vendor Case Table";
    const refs = {
      ...references,
      attributes: [
        ...references.attributes,
        { slug: "start", name: name.attribute, type: "date" as const },
      ],
    };
    const tabled = (patch: Partial<RuleTable> = {}, appliesWhen?: Applicability) =>
      withTable(
        { name: table, output: { name: name.field, otherwise: "standard" }, ...patch },
        appliesWhen,
      );
    const dated = withRequirement("legal", {
      appliesWhen: {
        any: [
          largeOrNew,
          {
            not: {
              all: [
                { attribute: "start", is: [{ op: ">=", value: { date: "2026-05-01" } }] },
                { attribute: "amount", is: [{ from: 0, to: 100, open: ["from", "to"] }] },
              ],
            },
          },
        ],
      },
    });
    const large = { attribute: "amount", is: [{ op: ">=" as const, value: 25000 }] };
    const fresh = { attribute: "vendor", is: ["new"] };
    const may = {
      from: { date: "2026-05-01" },
      to: { date: "2026-05-31" },
      open: ["from" as const],
    };
    const mixed = (appliesWhen: Applicability) =>
      definitionSentences(withRequirement("legal", { appliesWhen }), refs).requirements.legal;
    const definitions = [
      definitionSentences(dated, refs).requirements.legal,
      mixed({
        all: [
          large,
          { any: [{ all: [fresh] }, { not: { all: [{ attribute: "start", is: [may] }] } }] },
        ],
      }),
      mixed({ any: [{ all: [large, fresh, { attribute: "start", is: "-" }] }, { all: [fresh] }] }),
      definitionSentences(tabled(), refs).requirements.legal,
      ...(["unique", "any", "first", "collect"] as const).map(
        (hit) =>
          definitionSentences(tabled({ hit, output: { name: name.field } }), refs).tables?.risk,
      ),
      definitionSentences(tabled(), refs).tables?.risk,
    ] as string[];
    const changes = [
      ...definitionChanges(purchaseRequest, tabled(), refs),
      ...definitionChanges(
        tabled(),
        tabled({ hit: "unique", rules: [], cites: ["procurement-policy"] }),
        refs,
      ),
      ...definitionChanges(tabled(), { ...tabled({}, largeOrNew), tables: [] }, refs),
      ...definitionChanges(tabled({ cites: ["procurement-policy"] }), tabled(), refs),
      // No hit policy is `unique`, so naming it changes nothing.
      ...definitionChanges(tabled({ hit: undefined }), tabled({ hit: "unique" }), refs),
    ];
    const why = (definition: ProcessDefinition, facts: Record<string, Fact>) => {
      const { legal: _, ...openedAt } = caseWith().openedAt;
      const s = caseWith({
        definition,
        facts,
        openedAt,
        names: { ...names, attributes: { amount: name.attribute, vendor: name.field } },
      });
      return evaluate(s, at(2), actors.lee, "lee").requirements.find((r) => r.id === "legal")
        ?.whyRequired as string;
    };
    const reason = "Large Records Policy purchases need a second look.";
    const reasoned = tabled({
      rules: [
        { ...(vendorRisk.rules[0] as RuleTable["rules"][number]), reason },
        ...vendorRisk.rules.slice(1),
      ],
    });
    const explanations = [
      why(reasoned, { amount: 150000, vendor: "new" }),
      why(tabled(), { amount: 30000, vendor: "known" }),
      why(tabled(), { amount: 1, vendor: null }),
      why(tabled({ hit: "unique" }), { amount: 150000, vendor: "new" }),
      why(tabled({ hit: "any" }), { amount: 150000, vendor: "known" }),
      why(withRequirement("legal", { appliesWhen: largeOrNew }), { amount: 1, vendor: "new" }),
    ];
    const found = [
      findings.unknownReference(table, "region"),
      findings.testTypeMismatch(table, name.attribute, "a date"),
      ...verify({ ...tabled(), tables: [vendorRisk, vendorRisk] }, refs).findings.map(
        (f) => f.message,
      ),
    ].map((f) => (typeof f === "string" ? f : f.message));
    const sentences = [...definitions, ...changes, ...explanations, ...found];
    expect(sentences).toEqual([
      `Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, Vendor is new, ${name.attribute} is not on or after 1 May 2026, or Amount is not from 0 (not included) to 100 (not included), under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      `Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000 and either Vendor is new or ${name.attribute} is not from 2 May 2026 to 31 May 2026, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      `Legal review: a review by anyone with the Legal role, after Quote, when all of Amount is at least 25,000, Vendor is new, and ${name.attribute} is set, or Vendor is new, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.`,
      "Legal review: a review by anyone with the Legal role, after Quote, when Vendor Case Table is high, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, mandatory.",
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the one rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the rules that match, which must agree.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by every rule that matches.`,
      `${table}: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches, or standard when none matches.`,
      `Legal review now applies when ${table} is high.`,
      `${table} added: a rule table giving ${name.field} from Amount and Vendor by the first rule that matches, or standard when none matches.`,
      `${table} is now a rule table giving ${name.field} from Amount and Vendor by the one rule that matches, or standard when none matches.`,
      `The rules of ${table} changed.`,
      `${table} now cites Procurement policy.`,
      "Legal review now applies when Amount is at least 25,000 or Vendor is new.",
      `${table} removed.`,
      `${table} no longer cites Procurement policy.`,
      `Legal review applies when ${table} is high, under Procurement policy. ${name.attribute} is 150,000. ${table} is high: rule 1 matched. ${reason}`,
      `Legal review does not apply because ${name.attribute} is 30,000 and ${name.field} is known. It applies only when ${table} is high. ${table} is low: rule 3 matched.`,
      `Legal review does not apply because ${name.attribute} is 1 and ${name.field} is not set. It applies only when ${table} is high. No rule of ${table} matched, so it is standard.`,
      `Legal review does not apply because ${name.attribute} is 150,000 and ${name.field} is new. It applies only when ${table} is high. ${table} has no result: rules 1 and 2 match, and only one may.`,
      `Legal review does not apply because ${name.attribute} is 150,000 and ${name.field} is known. It applies only when ${table} is high. ${table} has no result: rules 1 and 3 match with different results.`,
      `Legal review applies when ${name.attribute} is at least 25,000 or ${name.field} is new, under Procurement policy. ${name.field} is new.`,
      `${table} refers to region, which does not exist.`,
      `${table} compares ${name.attribute} with a date, which it is not.`,
      "Two tables share the id risk.",
      "Budget review could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Legal review could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Approval could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then.",
      "Legal review applies when Vendor risk is high, under Procurement policy.",
      "Every approved case passes Legal review.",
      "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified.",
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      table,
      "Vendor risk",
      "Legal review",
      "Quote",
      "Procurement policy",
      "Legal",
    ]);
  });

  it("writes the sentences of vetoes, their override, strict, and claim by the rules", () => {
    const vetoes = withRequirement("legal", {
      enforcement: "strict",
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: name.outcome, effect: "vetoes" },
      ],
    });
    const direct = withMilestone("approved", { requires: ["legal"] }, vetoes);
    const sampleActors = { ...names, actors: { ...names.actors, lee: name.actor } };
    const vetoed = (definition: ProcessDefinition) =>
      caseWith({
        definition,
        names: sampleActors,
        decisions: [
          decision(2, "documents", "ana", { outcome: "Submit" }),
          decision(3, "legal", "lee", { outcome: name.outcome, effect: "vetoes", rationale: "No" }),
        ],
        lastSequence: 3,
      });
    const single = evaluate(vetoed(direct), at(4), actors.kim);
    const listed = evaluate(
      vetoed(withMilestone("approved", { requires: ["approval", "legal"] }, vetoes)),
      at(4),
    );
    const before = evaluate(
      caseWith({ ...vetoed(direct), decisions: vetoed(direct).decisions.slice(0, 1) }),
      at(4),
    );
    const entry = (patch: Partial<HistorySentenceEntry>): string =>
      historySentence(
        {
          command: "reassign",
          process_version_id: "pv1",
          requirement_id: "legal",
          decision_id: null,
          attribute_value_id: null,
          actor_id: "kim",
          authority: "eligibility",
          on_behalf_of_actor_id: null,
          channel: "web",
          reason: null,
          milestones_before: [],
          milestones_after: [],
          open_requirements_after: [],
          milestone_names_after: [],
          evidence_ids: [],
          detail: { changes: [], reassignment: { actor_ids: ["kim"] } },
          ...patch,
        },
        {
          actors: { kim: name.actor },
          requirements: { legal: name.requirement },
          milestones: {},
          attributes: {},
          outcomes: {},
          evidence: {},
          values: {},
          processVersions: {},
        },
      );
    const sentences = [
      definitionSentences(vetoes, references).requirements.legal as string,
      ...definitionChanges(purchaseRequest, vetoes, references),
      ...definitionChanges(
        vetoes,
        withRequirement("legal", { enforcement: "standard" }),
        references,
      ),
      single.requirements.find((r) => r.id === "legal")?.explanation as string,
      ...single.blockers,
      ...listed.blockers,
      `${name.outcome} ${consequence(before, single, { caseName: "Case 4", requirementId: "legal", outcome: name.outcome })}`,
      `Overriding the veto on Legal review ${consequence(single, before, { caseName: "Case 4", requirementId: "legal" })}`,
      evaluate(
        caseWith({
          reassignments: [{ ...reassignment(2, "legal", ["lee"]), byClaim: true }],
          lastSequence: 2,
        }),
        at(4),
        actors.lee,
        "lee",
      ).requirements.find((r) => r.id === "legal")?.whyYouMayAct as string,
      entry({}),
      entry({ detail: { changes: [], reassignment: { actor_ids: null } } }),
      entry({
        command: "override_veto",
        authority: "override",
        reason: "Covered by the agreement",
      }),
    ];
    expect(sentences).toEqual([
      "Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, by someone other than whoever submitted the case, due within 5 business days, strict; Accept Version blocks the Reviewed milestone until overridden.",
      "Legal review is now strict.",
      "The outcomes of Legal review changed.",
      "Legal review is no longer strict.",
      "The outcomes of Legal review changed.",
      `Vetoed by ${name.actor} on 1 May 2026: No.`,
      `The Approved milestone waits for Legal review, which ${name.actor} vetoed.`,
      "Budget review is waiting on Sam Lee.",
      `Legal review was vetoed by ${name.actor}.`,
      "Approval waits for the Reviewed milestone.",
      "The Approved milestone waits for Approval and Legal review.",
      `${name.outcome} blocks Legal review until the veto is overridden or the step reopened. Waiting on Sam Lee for Budget review.`,
      `Overriding the veto on Legal review returns Legal review to open. Waiting on Sam Lee for Budget review and on ${name.actor} for Legal review.`,
      "You assigned yourself this step.",
      `${name.actor} assigned themselves ${name.requirement}.`,
      `${name.actor} unassigned themselves from ${name.requirement}.`,
      `${name.actor} overrode the veto on ${name.requirement}: Covered by the agreement.`,
    ]);
    expectWritten(sentences, [...sampleNames, ...definitionNames(vetoes), "Procurement policy"]);
  });
  it("says the rule a requirement is decided by and who may decide it, above the decision", () => {
    const decidesBudget = (
      over: Partial<Parameters<typeof withRequirement>[1]>,
      eligible: string[],
      decided: string[] = [],
      reader?: string,
      more: Record<string, string> = {},
    ) =>
      evaluate(
        caseWith({
          definition: withRequirement("budget", over),
          eligibility: { ...caseWith().eligibility, budget: eligible },
          decisions: [
            decision(2, "documents", "ana"),
            ...decided.map((id, i) => decision(3 + i, "budget", id)),
          ],
          names: { ...names, actors: { ...names.actors, ...more } },
        }),
        at(9),
        undefined,
        reader,
      ).requirements.find((r) => r.id === "budget")?.whoDecides;
    const many = Object.fromEntries(
      ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => [id, `Person ${id[1]}`]),
    );
    const sentences = [
      decidesBudget({}, ["sam", "lee"], [], "sam"),
      decidesBudget({}, ["sam"]),
      decidesBudget({ satisfiedBy: { all: true } }, ["sam", "lee"]),
      decidesBudget({ satisfiedBy: { atLeast: 2 } }, ["sam", "lee", "kim"], ["kim"]),
      decidesBudget({ satisfiedBy: { atLeast: 3 } }, ["sam", "lee", "kim", "ana"], ["kim"]),
      decidesBudget({}, Object.keys(many), [], undefined, many),
    ] as string[];
    // Lee decided for Sam under a delegation: both hold a place, so only Kim is left (review S3).
    const onBehalf = evaluate(
      caseWith({
        definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
        eligibility: { ...caseWith().eligibility, budget: ["sam", "lee", "kim"] },
        decisions: [
          decision(2, "documents", "ana"),
          decision(3, "budget", "sam", { actorId: "lee" }),
        ],
      }),
      at(9),
    ).requirements.find((r) => r.id === "budget")?.whoDecides as string;
    // A delegate who may decide only for Sam is told so beside the rule that names Sam.
    const delegate = evaluate(
      caseWith({
        eligibility: { ...caseWith().eligibility, budget: ["sam"] },
        decisions: [decision(2, "documents", "ana")],
        delegations: [
          { from: "sam", to: "lee", kinds: ["review"], startsAt: at(0), endsAt: at(48) },
        ],
      }),
      at(9),
      actors.lee,
      "lee",
    ).requirements.find((r) => r.id === "budget")?.whoDecides as string;
    sentences.push(onBehalf, delegate);
    expect(sentences).toEqual([
      "Any one of you or Lee Park can decide.",
      "Sam Lee can decide.",
      "Each of Sam Lee and Lee Park must decide.",
      "Any one of Sam Lee or Lee Park can decide. Kim Chen has decided.",
      "2 of Sam Lee, Lee Park, and Ana Ruiz must decide. Kim Chen has decided.",
      "Any one of Person 1, Person 2, Person 3, Person 4, or 2 others can decide.",
      "Kim Chen can decide. Sam Lee has decided.",
      "Sam Lee can decide. You can decide for Sam Lee.",
    ]);
    // Fewer people left than decisions needed: no rule can be met, so no line (N1).
    expect(decidesBudget({ satisfiedBy: { atLeast: 3 } }, ["sam", "lee"])).toBeUndefined();
    expectWritten(sentences, stateNames(caseWith()));
  });
  it("writes the sentences of delegation by the rules", () => {
    const sampleActors = { ...names, actors: { ...names.actors, sam: name.actor } };
    const d: Delegation = {
      from: "sam",
      to: "lee",
      kinds: ["review", "approval"],
      startsAt: at(0),
      endsAt: new Date("2026-05-10T00:00:00Z"),
    };
    const s = caseWith({
      names: sampleActors,
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      delegations: [d],
      lastSequence: 3,
    });
    const offered = evaluate(s, at(4), actors.lee, "lee");
    const decided = run(
      s,
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-sam",
        outcome: "Approve",
        onBehalfOf: "sam",
      },
      actors.lee,
      at(4),
    );
    if (!decided.ok) throw new Error(decided.refusal.message);
    const refused = run(
      { ...s, delegations: [] },
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-no",
        outcome: "Approve",
        onBehalfOf: "sam",
      },
      actors.lee,
      at(4),
    );
    const actorsNamed = sampleActors.actors;
    const sentences = [
      offered.requirements.find((x) => x.id === "budget")?.whyYouMayAct as string,
      refused.ok ? "" : refused.refusal.message,
      decided.after.requirements.find((x) => x.id === "budget")?.explanation as string,
      delegationSentence(d, actorsNamed, at(4)),
      delegationSentence({ ...d, by: "sam" }, actorsNamed, at(4), "sam"),
      delegationSentence({ ...d, by: "kim" }, actorsNamed, at(4)),
      delegationSentence({ ...d, startsAt: new Date("2026-05-03T00:00:00Z") }, actorsNamed, at(4)),
      delegationSentence(d, actorsNamed, new Date("2026-05-11T00:00:00Z"), "lee"),
      delegationSentence(
        { ...d, revokedAt: new Date("2026-05-05T00:00:00Z") },
        actorsNamed,
        new Date("2026-05-06T00:00:00Z"),
        "sam",
      ),
      historySentence(
        {
          command: "decide",
          process_version_id: "pv1",
          requirement_id: "budget",
          decision_id: "d-sam",
          attribute_value_id: null,
          actor_id: "lee",
          authority: "delegation",
          on_behalf_of_actor_id: "sam",
          channel: "web",
          reason: null,
          milestones_before: [],
          milestones_after: [],
          open_requirements_after: [],
          milestone_names_after: [],
          evidence_ids: [],
          detail: { changes: [] },
        },
        {
          actors: actorsNamed,
          requirements: { budget: name.requirement },
          milestones: {},
          attributes: {},
          outcomes: { "d-sam": name.outcome },
          evidence: {},
          values: {},
          processVersions: {},
        },
      ),
    ];
    expect(sentences).toEqual([
      `${name.actor} delegated reviews to you until 9 May 2026.`,
      `Lee Park holds no delegation from ${name.actor} for Budget review.`,
      `Lee Park chose Approve for ${name.actor} on 1 May 2026.`,
      `${name.actor} delegated reviews and approvals to Lee Park until 9 May 2026.`,
      "You delegated reviews and approvals to Lee Park until 9 May 2026.",
      `${name.actor}'s reviews and approvals were delegated to Lee Park by Kim Chen until 9 May 2026.`,
      `${name.actor} delegated reviews and approvals to Lee Park from 3 May 2026 until 9 May 2026.`,
      `${name.actor}'s delegation of reviews and approvals to you ended on 9 May 2026.`,
      "Your delegation of reviews and approvals to Lee Park was revoked on 5 May 2026.",
      `Lee Park chose ${name.outcome} on ${name.requirement} for ${name.actor}.`,
    ]);
    expectWritten(sentences, [...sampleNames, "Budget review", "Lee Park", "Kim Chen", "Approve"]);
    // What the delegate is told (wave 7, daily walkthrough D-5).
    const told = (over: Partial<Delegation>, ended?: "back" | "called_off", endedBy?: string) =>
      delegationNotice(
        { ...d, ...over },
        { from: name.actor, projects: ["Purchasing", "Grants"], now: at(4), ended, endedBy },
      );
    const notices = [
      told({}),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }),
      told({}, "back"),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }, "called_off"),
      told({}, "back", "Kim Chen"),
      told({ startsAt: new Date("2026-05-03T00:00:00Z") }, "called_off", "Kim Chen"),
    ];
    expect(notices).toEqual([
      `${name.actor} is away until 9 May 2026. You decide their reviews and approvals in Purchasing and Grants.`,
      `${name.actor} is away from 3 May 2026 until 9 May 2026. You decide their reviews and approvals in Purchasing and Grants.`,
      `${name.actor} is back. Their decisions return to them.`,
      `${name.actor} will not be away from 3 May 2026 after all. Their decisions stay with them.`,
      `Kim Chen ended ${name.actor}'s delegation to you. Their decisions return to them.`,
      `Kim Chen called off ${name.actor}'s delegation to you from 3 May 2026.`,
    ]);
    expectWritten(notices, [...sampleNames, "Purchasing", "Grants", "Kim Chen"]);
  });

  it("writes the sentences of conditions by the rules", () => {
    const hint = "Name what the vendor must send.";
    const withCondition = (blocks: { milestone: string } | { closure: true }) =>
      withRequirement("legal", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          {
            name: name.outcome,
            effect: "satisfies_with_condition",
            condition: {
              text: hint,
              owner: { role: "Finance" },
              verifier: { role: "Legal" },
              blocks,
            },
          },
          { name: "Return", effect: "returns", returns: ["documents"] },
        ],
      });
    const sampleActors = { ...names, actors: { ...names.actors, lee: name.actor } };
    const provide = "legal-condition-1-provide";
    const verifier = "legal-condition-1-verify";
    const start = (blocks: { milestone: string } | { closure: true } = { milestone: "approved" }) =>
      caseWith({
        definition: withCondition(blocks),
        names: sampleActors,
        evidence: [
          document(2, "documents", "doc-quote", "v1"),
          document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
        ],
        decisions: [
          decision(3, "documents", "ana", { outcome: "Submit" }),
          decision(3, "budget", "sam"),
        ],
        eligibility: { ...caseWith().eligibility, [provide]: ["sam"], [verifier]: ["lee"] },
        delegations: [
          { from: "lee", to: "kim", kinds: ["review"], startsAt: at(0), endsAt: at(240) },
        ],
        lastSequence: 3,
      });
    const step = (state: CaseState, input: Parameters<typeof run>[1], who: Actor, when = 4) => {
      const r = run(state, input, who, at(when));
      if (!r.ok) throw new Error(r.refusal.message);
      return r;
    };
    const decide = (requirementId: string, outcome: string, more = {}) =>
      ({
        command: "decide",
        requirementId,
        decisionId: `w-${requirementId}-${outcome}`,
        outcome,
        ...more,
      }) as const;
    const setting = decide("legal", name.outcome, { conditionText: name.field });
    const set = step(start(), setting, actors.lee);
    const closure = step(start({ closure: true }), setting, actors.lee);
    const behalf = step(start(), { ...setting, onBehalfOf: "lee" }, actors.kim);
    const approved = step(set.state, decide("approval", "Approve"), actors.kim, 5);
    const provided = step(set.state, decide(provide, "Submit"), actors.sam, 6);
    const met = step(provided.state, decide(verifier, "Accept"), actors.lee, 30);
    const waive = {
      command: "waive-requirement",
      requirementId: verifier,
      reason: "Seen.",
    } as const;
    const waived = step(provided.state, waive, actors.kim, 54);
    const returned = step(
      set.state,
      decide("legal", "Return", { rationale: "Again" }),
      actors.lee,
      76,
    );
    const fact = { command: "set-fact", attribute: "amount", value: 100 } as const;
    const small = step(set.state, fact, actors.kim, 5);
    const closed = step(set.state, { command: "close-case", reason: "Done." }, actors.kim, 5);
    const req = (r: typeof set, id: string) => r.after.requirements.find((x) => x.id === id);
    const sentence = (r: typeof set) => r.after.conditions?.[0]?.sentence as string;
    const entry: HistorySentenceEntry = {
      command: "decide",
      process_version_id: "pv1",
      requirement_id: "legal",
      decision_id: "w",
      attribute_value_id: null,
      actor_id: "lee",
      authority: "eligibility",
      on_behalf_of_actor_id: null,
      channel: "email",
      reason: "Looks fine otherwise",
      milestones_before: [],
      milestones_after: [],
      open_requirements_after: [],
      milestone_names_after: [],
      evidence_ids: [],
      detail: { changes: set.entry.detail.changes },
    };
    const historyNames = {
      actors: sampleActors.actors,
      requirements: { legal: name.requirement, security: name.other },
      milestones: {},
      attributes: {},
      outcomes: { w: name.outcome },
      evidence: {},
      values: {},
      processVersions: {},
    };
    const added = {
      kind: "added",
      requirementId: "security",
      spec: set.state.definition.requirements[0],
      sequence: 2,
      at: at(2).toISOString(),
      by: "kim",
    } as const;
    const sentences = [
      req(set, provide)?.whyRequired as string,
      req(set, verifier)?.whyRequired as string,
      asks(set.state, at(4), actors.sam).get(provide)?.ask as string,
      asks(provided.state, at(6), actors.lee).get(verifier)?.ask as string,
      sentence(set),
      sentence(closure),
      sentence(behalf),
      sentence(met),
      sentence(waived),
      sentence(returned),
      req(returned, provide)?.explanation as string,
      sentence(small),
      req(small, provide)?.explanation as string,
      sentence(closed),
      ...approved.after.milestones.map((m) => m.explanation),
      ...approved.after.blockers,
      `${name.outcome} ${consequence(set.before, set.after, { caseName: "Case 4", requirementId: "legal", outcome: name.outcome })}`,
      historySentence(entry, historyNames),
      historySentence(
        {
          ...entry,
          command: "add_requirement",
          reason: null,
          requirement_id: "security",
          detail: { changes: [added] },
        },
        historyNames,
      ),
    ];
    const setThis = `${name.actor} set a condition on Legal review on 1 May 2026: ${name.field}.`;
    expect(sentences).toEqual([
      `${setThis} ${hint} It blocks the Approved milestone until it is met.`,
      setThis,
      `Meet the condition ${name.field}.`,
      `Verify the condition ${name.field}.`,
      `${setThis} It blocks the Approved milestone until it is met.`,
      `${setThis} It blocks the end of the case until it is met.`,
      // Under a delegation it names the Actor acted for.
      `${setThis} It blocks the Approved milestone until it is met.`,
      `${setThis} It was met on 2 May 2026.`,
      `${setThis} It was met on 3 May 2026.`,
      `${setThis} It was withdrawn on 4 May 2026, when the decision that set it was superseded.`,
      `${name.field} was withdrawn on 4 May 2026, when the decision that set it was superseded.`,
      `${setThis} It is withdrawn while Legal review does not apply.`,
      `${name.field} is withdrawn while Legal review does not apply.`,
      `${setThis} It ended with the case.`,
      "The Reviewed milestone has been reached.",
      `The Approved milestone waits for the condition ${name.field}, which is waiting on Sam Lee.`,
      `The Approved milestone waits for the condition ${name.field}, which is waiting on Sam Lee.`,
      `${name.outcome} satisfies Legal review, sets the condition ${name.field}, opens Approval, and reaches the Reviewed milestone. Waiting on Kim Chen for Approval and on Sam Lee for ${name.field}.`,
      `${name.actor} chose ${name.outcome} on ${name.requirement} by email: ${name.field}. Looks fine otherwise.`,
      `${name.actor} added ${name.other} by email.`,
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      ...definitionNames(withCondition({ closure: true })),
      "Sam Lee",
      "Kim Chen",
    ]);
  });

  it("writes the sentences of External Participants by the rules (2)", () => {
    const now = new Date(Date.UTC(2026, 8, 2, 10));
    const { dana, rowan } = participants;
    const asked = evaluate(partyCase(), now, dana, "dana");
    const nobody = evaluate(
      partyCase({ facts: { party: "marrow" }, eligibility: { "q2-reports": [], "q2-review": [] } }),
      now,
      rowan,
      "rowan",
    );
    const reports = (e: typeof asked) => e.requirements.find((r) => r.id === "q2-reports");
    const sentences = [
      reports(asked)?.whyYouMayAct as string,
      reports(nobody)?.explanation as string,
      nobody.headline as string,
      ...nobody.blockers,
      definitionSentences(partyReports, {
        policies: [],
        attributes: [{ slug: "party", name: "Subrecipient", type: "record_reference" }],
        documentTypes: [
          { slug: "financial-report", name: "Financial report" },
          { slug: "performance-report", name: "Performance report" },
        ],
      }).requirements["q2-reports"] as string,
      `Waiting on ${participantLabel("Dana Reyes", "Ferncliff Housing Alliance")}.`,
      ...(["assigned", "reassigned", "returned", "overdue", "resent"] as const).map((kind) =>
        participantNotice.lead(kind, {
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: "Quarter 2 reports",
        }),
      ),
      ...(["assigned", "returned", "overdue", "resent", "reminder"] as const).map((kind) =>
        participantNotice.lead(kind, {
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: "Send the signed audit",
          condition: true,
        }),
      ),
      ...participantNotice.introduction(
        "Avery Admin",
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      ...participantNotice.introduction(
        null,
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      addedByOrganization("Kettle Basin Community Action Agency"),
      participantNotice.replies("Avery Admin", "Kettle Basin Community Action Agency"),
      participantNotice.replies(null, "Kettle Basin Community Action Agency"),
      ...(["submission", "condition", "acknowledgement"] as const).map((asked) =>
        participantPage.ask({
          organization: "Kettle Basin Community Action Agency",
          party: "Ferncliff Housing Alliance",
          requirement: asked === "condition" ? "Send the signed audit" : "Quarter 2 reports",
          asked,
        }),
      ),
      participantPage.ready("Kettle Basin Community Action Agency", "Submit"),
      participantPage.next("Kettle Basin Community Action Agency", false),
      participantPage.next("Kettle Basin Community Action Agency", true),
      participantPage.addedYou(
        "Avery Admin",
        "Kettle Basin Community Action Agency",
        "Ferncliff Housing Alliance",
      ),
      participantPage.addedYou(null, "Kettle Basin Community Action Agency", null),
      participantPage.noteHelp("Kettle Basin Community Action Agency"),
      // A receipt, a result, and a used link's page (wave 7, outside O21, O22).
      participantNotice.received("Kettle Basin", "Quarter 2 reports"),
      participantNotice.received("Kettle Basin", "Send the ledger", true),
      participantNotice.accepted("Kettle Basin", "Quarter 2 reports"),
      participantNotice.acceptedWithCondition(
        "Kettle Basin",
        "Quarter 2 reports",
        "Send the ledger for June",
      ),
      participantNotice.nothingMore,
      participantNotice.sentAt("22 October 2026, 14:05 EDT"),
      participantNotice.asked([
        { name: "Financial report", missing: true },
        { name: "Performance report", missing: false },
      ]),
      participantNotice.preview({ missing: ["Financial report", "Performance report"] }),
      participantNotice.preview({
        missing: ["Performance report"],
        due: "Due Tuesday 10 November 2026.",
      }),
      participantNotice.preview({
        returned: "The performance report covers July only.",
        missing: [],
      }),
      participantPage.did("Quarter 2 reports", false, "22 October 2026"),
      participantPage.did("Delivery", true, "22 October 2026"),
      ...(["reviewing", "accepted", "again"] as const).map((state) =>
        participantPage.standing("Kettle Basin", state),
      ),
      accessCode.notice("Kettle Basin", "Avery Admin"),
      accessCode.ask("Kettle Basin", true),
      accessCode.ask("Kettle Basin", false),
      accessCode.unset("Kettle Basin"),
      addThenDecide(["Single audit reporting package"], "Accept"),
      addThenDecide(["Financial report", "Performance report"], "Submit"),
      addThenDecide([], "Submit"),
      automaticStart(new Date("2026-10-21T08:00:00Z")),
    ];
    expect(sentences).toEqual(
      expect.arrayContaining([
        "Add the single audit reporting package above, then Accept.",
        "Add the financial report and performance report above, then Submit.",
        "Add what is missing above, then Submit.",
        "Started automatically on 21 October 2026.",
      ]),
    );
    // A button's label, not a sentence: what each kind asks of the reader.
    expect(
      (["approval", "review", "submission", "acknowledgement"] as const).map((k) =>
        noticeAction(k),
      ),
    ).toEqual([
      "Review and decide",
      "Review and decide",
      "Add what is asked",
      "Review and acknowledge",
    ]);
    // A Condition's verification, Accept or Return, is a decision.
    expect(noticeAction("acknowledgement", 2)).toBe("Review and decide");
    // While files are missing, the button asks for them.
    expect(noticeAction("review", 1, { types: ["Single audit reporting package"] })).toBe(
      "Add the single audit reporting package",
    );
    expect(noticeAction("review", 1, { types: [] })).toBe("Add what is asked");
    // The approval card's own lines (ADR 0014), which the same rules hold; its status while a press
    // is recorded is a status, ADR 0014's words, not a sentence.
    const { recording, ...cardLines } = approvalCard;
    expect(recording).toBe("Recording your decision…");
    sentences.push(
      ...Object.values(cardLines).filter((v): v is string => typeof v === "string"),
      approvalCard.elsewhere(["Return", "Reject"]),
      approvalCard.connected("teams", "Avery Admin"),
      approvalCard.connected("slack", "Avery Admin"),
      approvalCard.notConnected("slack"),
      approvalCard.disconnected("teams"),
      approvalCard.notRecorded("Approve", "Avery Admin chose Reject on 11 October 2026."),
      approvalCard.connectCode("123456", "Avery Admin").summary,
      ...approvalCard.connectCode("123456", "Avery Admin").lines,
    );
    // A pasted case link's preview (wave 7, CMP-7).
    sentences.push(
      linkPreview.stages(["Review"]) as string,
      linkPreview.stages(["Review", "Legal review"]) as string,
      linkPreview.ended("approved"),
      linkPreview.summary("Purchase request", 12, [
        "In Review.",
        null,
        "Waiting on Rowan Reviewer for Legal review.",
      ]),
      linkPreview.connect("slack"),
      linkPreview.connect("teams"),
      linkPreview.asOf(new Date("2026-10-24T10:15:07Z")),
      linkPreview.offer(12),
      linkPreview.shown(12),
      linkPreview.notShown(12),
      linkPreview.unavailable,
    );
    expect(linkPreview.asOf(new Date("2026-10-24T10:15:07Z"))).toBe(
      "As of 24 October 2026, 10:15:07 UTC.",
    );
    expect(linkPreview.stages([])).toBeNull();
    expect(linkPreview.summary("Purchase request", 12, ["In Review.", null])).toBe(
      "Purchase request, Case 12. In Review.",
    );
    expect(approvalCard.connectCode("042917", "Avery Admin").title).toBe(
      "Your OfRecord code is 042 917",
    );
    expect(approvalCard.elsewhere(["Return", "Reject"])).toBe(
      "To choose Return or Reject, open it in OfRecord.",
    );
    expect(sentences).toContain(
      "Kettle Basin Community Action Agency asks Ferncliff Housing Alliance to meet a condition.",
    );
    expect(sentences).toEqual(
      expect.arrayContaining([
        "Kettle Basin Community Action Agency asks you to meet a condition.",
        "Kettle Basin Community Action Agency sent the condition back.",
        "Kettle Basin Community Action Agency still asks you to meet a condition.",
        "The condition for Kettle Basin Community Action Agency is overdue.",
        "Here is a new link for the condition.",
        "Kettle Basin received your Quarter 2 reports.",
        "Kettle Basin received what you sent for the condition.",
        "Kettle Basin accepted your Quarter 2 reports.",
        "Kettle Basin accepted your Quarter 2 reports, with a condition: Send the ledger for June.",
        "Still needed: financial report. Received: performance report.",
        "Still needed: financial report and performance report. No account needed.",
        "Still needed: performance report. Due Tuesday 10 November 2026. No account needed.",
        "Sent back: The performance report covers July only.",
        "You sent Quarter 2 reports on 22 October 2026.",
        "You acknowledged Delivery on 22 October 2026.",
        "Kettle Basin sent it back, so it needs you again. Ask for a new link below.",
        "You need an access code, which Avery Admin at Kettle Basin gives you by phone or in person. It is not in this email.",
        "Kettle Basin gives you this code by phone or in person, never by email. Don't have it? Reply to the email to ask for it.",
        "Kettle Basin gives you this code by phone or in person, never by email. Don't have it? Ask Kettle Basin for it.",
      ]),
    );
    expect(participantNotice.action("Send the signed audit", true)).toBe("Open the condition");
    // The subject leads with the act and names the ask, the Party, and the day (wave 7, outside O1).
    expect(
      participantNotice.subject({
        asked: "submission",
        requirement: "Quarter 2 reports",
        party: "Ferncliff Housing Alliance",
        due: "due 10 Nov",
      }),
    ).toBe("Submit: Quarter 2 reports for Ferncliff Housing Alliance, due 10 Nov");
    expect(
      participantNotice.subject({
        asked: "condition",
        requirement: "Send the ledger",
        party: null,
      }),
    ).toBe("Meet a condition");
    expect(
      participantNotice.subject({
        asked: "acknowledgement",
        requirement: "Delivery",
        party: "Ferncliff Housing Alliance",
      }),
    ).toBe("Acknowledge: Delivery for Ferncliff Housing Alliance");
    expect(participantPage.replace("Performance report")).toBe("Replace the performance report");
    expect(sentences).toContain(
      "Avery Admin at Kettle Basin Community Action Agency added you for Ferncliff Housing Alliance.",
    );
    expect(sentences).toContain("Kettle Basin Community Action Agency has your acknowledgement.");
    expect(reports(nobody)?.noOneInvited).toEqual({
      partyRecordId: "marrow",
      sentence: "No one at Marrow Hill Senior Services is invited.",
    });
    expect(reports(asked)?.noOneInvited).toBeUndefined();
    expect(sentences).toContain("You were invited to act for Ferncliff Housing Alliance.");
    expect(sentences).toContain("No one at Marrow Hill Senior Services is invited.");
    expectWritten(sentences, [
      "Ferncliff Housing Alliance",
      "Marrow Hill Senior Services",
      "Quarter 2 reports",
      "Quarter 2 review",
      "Subrecipient",
      "Dana Reyes",
      "Reviewed",
      "Kettle Basin Community Action Agency",
      "Avery Admin",
      "Send the signed audit",
    ]);
  });

  it("writes the sentences of the subrecipient monitoring templates by the rules", () => {
    const refs = subrecipientReferences;
    const day = (d: string) => new Date(`${d}T10:00:00Z`);
    const { rowan, ada } = people;
    const step = (state: CaseState, input: Parameters<typeof run>[1], who: Actor, d: string) => {
      const r = run(state, input, who, day(d));
      if (!r.ok) throw new Error(r.refusal.message);
      return r;
    };
    const of = (s: CaseState, id: string, d: string) =>
      evaluate(s, day(d)).requirements.find((r) => r.id === id);
    // A nonprofit's fiscal year to 31 December 2025, its audit accepted 15 May 2026, later corrected to 20 May.
    let audit = subrecipientCase(singleAuditFollowUp, {
      entity_type: "nonprofit",
      fiscal_year_end: "2025-12-31",
      federal_expenditures: 2900000,
      audit_accepted: null,
      findings_on_subaward: null,
    });
    const steps: [Parameters<typeof run>[1], Actor][] = [
      [upload("audit-obtained", "single-audit-reporting-package"), rowan],
      [decide("audit-obtained", "Accept"), rowan],
      [fact("findings_on_subaward", "yes"), rowan],
      [decide("audit-review", "Accept"), rowan],
    ];
    const opened = step(audit, ...(steps[0] as [Parameters<typeof run>[1], Actor]), "2026-01-02");
    const pending = of(opened.state, "audit-obtained", "2026-01-02")?.dueSentence;
    for (const [input, who] of steps) audit = step(audit, input, who, "2026-05-01").state;
    const unset = of(audit, "management-decision", "2026-05-02")?.dueSentence;
    audit = step(audit, fact("audit_accepted", "2026-05-15"), rowan, "2026-05-16").state;
    const moved = step(audit, fact("audit_accepted", "2026-05-20"), rowan, "2026-05-21");
    const due = [
      of(moved.state, "management-decision", "2026-06-01")?.dueSentence,
      of(moved.state, "management-decision", "2026-11-25")?.dueSentence,
    ];
    const sustained = step(
      step(
        moved.state,
        upload("management-decision", "management-decision-letter"),
        ada,
        "2026-11-02",
      ).state,
      decide("management-decision", "Sustain with corrective action", {
        conditionText: "Carry out the corrective action for finding 2026-002",
      }),
      ada,
      "2026-11-03",
    );
    const rechecked = historySentence(
      {
        command: moved.entry.command,
        process_version_id: "pv1",
        requirement_id: null,
        decision_id: null,
        attribute_value_id: null,
        actor_id: "rowan",
        authority: moved.entry.authority,
        on_behalf_of_actor_id: null,
        channel: "web",
        reason: null,
        milestones_before: [],
        milestones_after: [],
        open_requirements_after: [],
        milestone_names_after: [],
        evidence_ids: [],
        detail: moved.entry.detail,
      },
      {
        ...sustained.state.names,
        requirements: {
          "audit-review": "Audit review",
          "management-decision": "Management decision",
        },
        milestones: {},
        outcomes: {},
        evidence: {},
        values: {},
        processVersions: {},
      },
    );
    // A subaward whose repeat finding makes it high, awarded, with payments withheld on 2 February 2027.
    let subaward = subrecipientCase(subawardMonitoring, {
      level_set: null,
      latest_audit: "clean",
      repeat_finding: "yes",
      fraud_indicators: "no",
      open_corrective_action: "no",
      prior_experience: "same",
      new_personnel_or_systems: "no",
      federal_monitoring: "none known",
      budget_period_start: "2026-07-01",
    });
    const site = of(subaward, "site-visit", "2026-07-02")?.whyRequired;
    const strict = run(
      subaward,
      { command: "waive-requirement", requirementId: "exclusion", reason: "Known." },
      { ...rowan, permissions: [...rowan.permissions, "project.waive"] },
      day("2026-07-02"),
    );
    subaward = step(
      subaward,
      { command: "add-requirement", requirementId: "enforcement", reason: "Match." },
      ada,
      "2027-02-01",
    ).state;
    const withheld = step(
      subaward,
      decide("enforcement", "Withhold payments", {
        conditionText: "Restore the match documentation",
      }),
      ada,
      "2027-02-02",
    );
    const definitions = [singleAuditFollowUp, subawardMonitoring].flatMap((d) => {
      const s = definitionSentences(d, refs);
      return [s.requirements, s.stages, s.milestones, s.tables ?? {}].flatMap(Object.values);
    });
    const sentences = [
      definitionSentences(singleAuditFollowUp, refs).requirements["management-decision"] as string,
      definitionSentences(singleAuditFollowUp, refs).requirements["audit-obtained"] as string,
      pending as string,
      unset as string,
      ...(due as string[]),
      rechecked,
      sustained.after.conditions?.[0]?.sentence as string,
      withheld.after.conditions?.[0]?.sentence as string,
      site as string,
      strict.ok ? "" : strict.refusal.message,
      ...noticeLead("assigned", {
        requirement: "Single audit obtained",
        caseNumber: 4,
        escalated: true,
      }),
    ];
    expect(sentences).toEqual([
      "Management decision: an approval by anyone with the Finance director role, after Audit review, when Audit required is yes and Findings on our subaward is not set to no, asking for the management decision letter, under 2 CFR 200.521 and 2 CFR 200.332(e), by someone other than whoever submitted the case, due 6 months after Audit accepted, mandatory.",
      "Single audit obtained: a review by anyone with the Grants manager role, when Audit required is yes, asking for the single audit reporting package, under 2 CFR 200.512(a), 2 CFR 200.512(b), 2 CFR 200.332(g), and Subrecipient monitoring procedures, by someone other than whoever submitted the case, due 9 months after Fiscal year end, from month end to month end, or the next business day, escalated to anyone with the Finance director role 30 days after it is overdue, mandatory.",
      "It is due on 30 September 2026, 9 months after Fiscal year end (31 December 2025), or the next business day.",
      "It has no deadline until Audit accepted is set.",
      "It is due on 20 November 2026, 6 months after Audit accepted (20 May 2026).",
      "It was due on 20 November 2026, 6 months after Audit accepted (20 May 2026).",
      "Rowan Reviewer changed the case details. Audit review is now due on 20 August 2026, not 15 August 2026. Management decision is now due on 20 November 2026, not 15 November 2026.",
      "Ada Approver set a condition on Management decision on 3 November 2026: Carry out the corrective action for finding 2026-002. It blocks the end of the case until it is met.",
      "Ada Approver set a condition on Enforcement review on 2 February 2027: Restore the match documentation. It blocks the end of the case until it is met.",
      "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold.",
      "Exclusion check is strict and cannot be waived.",
      "Single audit obtained is overdue and was escalated to you.",
    ]);
    expectWritten(
      [...sentences, ...definitions],
      [
        ...definitionNames(singleAuditFollowUp),
        ...definitionNames(subawardMonitoring),
        ...refs.attributes.map((a) => a.name),
        ...refs.policies.map((p) => p.name),
        ...refs.documentTypes.map((t) => t.name),
        "Monitoring level",
        "Audit required",
        "Ada Approver",
        "Carry out the corrective action for finding 2026-002",
        "Restore the match documentation",
      ],
    );
  });

  it("writes the explanations no other case here reads, by the rules", () => {
    const ok = okAt(at(10));
    const quote = document(2, "documents", "doc-quote", "v1");
    const just = document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" });
    const base = renamed(
      caseWith({
        evidence: [quote, just],
        decisions: [
          decision(3, "documents", "ana", { outcome: "Submit", evidenceIds: [quote.id, just.id] }),
          decision(4, "budget", "sam"),
          decision(5, "legal", "lee"),
        ],
        lastSequence: 5,
      }),
    );
    const read = (s: CaseState, when = at(10), reader?: string) => {
      const e = evaluate(s, when, actors.kim, reader);
      return [
        ...e.requirements.flatMap((r) => [
          r.explanation,
          r.whyRequired,
          r.dueSentence,
          r.whyYouMayAct,
          ...r.needsReconfirmation.map((x) => x.trigger),
        ]),
        ...e.stages.map((x) => x.explanation),
        ...e.blockers,
      ].filter((x): x is string => typeof x === "string");
    };
    // A Return reopens what it sends back, and the Approval waits for its resubmission.
    const returned = ok(
      base,
      decide("approval", "Return", { rationale: "The quote is old" }),
      actors.kim,
    );
    const remove = {
      command: "remove-requirement",
      requirementId: "budget",
      reason: "Below the bar",
    } as const;
    const extra: Requirement = {
      id: "extra",
      name: "Insurance Record Check",
      kind: "review",
      satisfiedBy: { atLeast: 2 },
      assignment: { role: "Finance" },
      outcomes: [{ name: "Approve", effect: "satisfies" }],
    };
    const add = {
      command: "add-requirement",
      requirement: extra,
      reason: "Insurer asks",
      references,
    } as const;
    const sentences = [
      ...read(returned.state),
      ...read(ok(base, remove, actors.kim).state),
      ...read(ok(base, add, actors.kim).state),
      ...read({ ...base, policies: base.policies.filter((p) => p.versionId !== "pp-v2") }),
      ...read(renamed(caseWith()), at(9)),
      ...read(renamed(caseWith()), at(200)),
      ...read(partyCase({ names: { ...partyCase().names, parties: {} } }), at(10), "dana"),
      consequence(evaluate(base, at(10)), returned.after, {
        caseName: "Case 4",
        requirementId: "approval",
        outcome: "Return",
      }),
      `${describeTests(name.attribute, { not: ["a", "b"] })}.`,
    ];
    const said = sentences.join(" ");
    for (const part of [
      "returned it from",
      "waits for it to be resubmitted",
      "was removed.",
      "was removed by",
      "was added by",
      "(no version in force today)",
      "It is due on",
      "days ago.",
      "You were asked to act on this step.",
      "stage is active",
      "stage begins at",
      "pending.",
      "neither",
    ])
      expect(said).toContain(part);
    expectWritten(
      sentences.map((x) => (/^[a-z]/.test(x) ? `Returning it ${x}` : x)),
      [
        ...stateNames(base),
        ...stateNames(partyCase()),
        "Insurance Record Check",
        name.attribute,
        "you",
      ],
    );
  });
});

/** Every name a definition carries: Requirements, their Outcomes and Roles, Stages, Milestones. */
function definitionNames(d: ProcessDefinition): string[] {
  return [
    ...d.requirements.flatMap((r) => [
      r.name,
      ...(r.outcomes ?? []).map((o) => o.name),
      ...("role" in r.assignment ? [r.assignment.role] : []),
    ]),
    ...(d.stages ?? []).map((s) => s.name),
    ...d.milestones.map((m) => m.name),
    "Approve",
    "Return",
    "Submit",
    "Acknowledge",
  ];
}

function stateNames(s: CaseState): string[] {
  return [
    ...definitionNames(s.definition),
    ...Object.values(s.names).flatMap((m: Record<string, string> | undefined) =>
      Object.values(m ?? {}),
    ),
    ...s.policies.map((p) => p.name),
  ];
}

/** The fixture with every authored name made distinctive: "Zed Decision" for the Stage "Decision". */
function renamed(s: CaseState): CaseState {
  const zed = (n: string) => `Zed ${n}`;
  const map = (m: Record<string, string> = {}) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, zed(v)]));
  return {
    ...s,
    definition: {
      ...s.definition,
      requirements: s.definition.requirements.map((r) => ({ ...r, name: zed(r.name) })),
      stages: (s.definition.stages ?? []).map((x) => ({ ...x, name: zed(x.name) })),
      milestones: s.definition.milestones.map((x) => ({ ...x, name: zed(x.name) })),
    },
    names: {
      actors: map(s.names.actors),
      attributes: map(s.names.attributes),
      documentTypes: s.names.documentTypes,
      documents: map(s.names.documents),
      forms: map(s.names.forms),
    },
    policies: policies.map((p) => ({ ...p, name: zed(p.name) })),
  };
}

describe("how the engine writes a new case's files and what it took from them (wave 7)", () => {
  it("says how a file's type was set: by rule, by the person, or a guess the person kept", () => {
    const riley = name.actor;
    const said = [
      typeSourceSentence("only_type", riley),
      typeSourceSentence("check", riley),
      typeSourceSentence("file_name", riley),
      typeSourceSentence("person", riley),
    ];
    expect(said).toEqual([
      "Type set by rule.",
      `Type guessed by a check, kept by ${riley}.`,
      `Type guessed from its file name, kept by ${riley}.`,
      `Type chosen by ${riley}.`,
    ]);
    expectWritten(said as string[], sampleNames);
  });

  it("says where a fact's value came from, a value read in a file, and one a check read back", () => {
    expect(factSourceSentence("Quote", name.actor)).toBe(
      `from the quote, accepted by ${name.actor}`,
    );
    const said = [offerSentence("Quote", "1,050.00 USD"), takenSentence("Amount", "Quote")];
    expect(said).toEqual(["The quote says 1,050.00 USD.", "Amount was taken from the quote."]);
    expectWritten(said, sampleNames);
    // A value check whose compared value was taken from the file it read says so, to the requester
    // and the reviewer alike, never "found no concern".
    const run = {
      name: name.check,
      settingInForce: "advise" as const,
      result: "clear" as const,
      unavailableReason: null,
      confidence: null,
      steering: false,
      cut: false,
      document: "Quote",
      compared: {
        parsed: "1,050.00 USD",
        expected: "1,050.00 USD",
        label: "Amount",
        outcome: true,
        taken: true,
      },
    };
    expect(reviewerSentences(run)).toEqual(["Amount was taken from the quote."]);
  });

  it("says whom a submission sent the case to, never the reader", () => {
    const submitted = caseWith({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      decisions: [decision(3, "documents", "ana")],
      facts: { amount: 30000 },
    });
    const sent = sentTo(submitted, at(9), "ana");
    expect(sent).toBe("Sent to Sam Lee for Budget review and to Lee Park for Legal review.");
    expectWritten([sent as string], sampleNames);
    expect(sentTo(caseWith(), at(9), "ana")).toBeNull();
  });
});

describe("what emails and emailed pages say of hearing less, stepping aside, and conditions (wave 7)", () => {
  it("says why a Member got a notice, that replies go nowhere, and where to change it (ET-7)", () => {
    const lines = [
      noticeFooter.why("assigned", { requirement: "Approval" }) as string,
      noticeFooter.why("mentioned", { by: "Rowan Reviewer" }) as string,
      noticeFooter.why("decided", { caseNumber: 12 }) as string,
      noticeFooter.why("view_matched", { view: "Open purchases" }) as string,
      noticeFooter.why("digest", {}) as string,
      noticeFooter.noReply,
      noticeFooter.stopped,
    ];
    expect(lines.slice(0, 5)).toEqual([
      "You got this because Approval is waiting on you.",
      "You got this because Rowan Reviewer mentioned you.",
      "You got this because you follow Case 12.",
      "You got this because you subscribe to Open purchases.",
      "You got this because you get a daily summary.",
    ]);
    expect(noticeFooter.why("invited", {})).toBeUndefined();
    expectWritten(lines, sampleNames);
  });

  it("offers stepping aside while others may decide, else tells who may reassign (outside O25, O26)", () => {
    const lines = [
      stepAside.offer(["Avery Admin"], "approval"),
      stepAside.offer(["Avery Admin", "Sam Lee"], "review"),
      stepAside.done(["Avery Admin"]),
      stepAside.lead("Ada Approver", "Approval"),
      stepAside.comment("Approval", "I am away until 3 November."),
      cantDo.offer(["Avery Admin"]),
      cantDo.comment("Approval", "I am away until 3 November."),
      cantDo.said(cantDo.title("Ada Approver", "approval", "Grant writing course"), "I am away."),
      cantDo.acknowledge,
    ];
    expect(lines.slice(0, 4)).toEqual([
      "Avery Admin can also approve this. Step aside, and only they are asked.",
      "Avery Admin or Sam Lee can also review this. Step aside, and only they are asked.",
      "You stepped aside. Avery Admin is asked now.",
      "Ada Approver stepped aside from Approval. It is waiting on you.",
    ]);
    expect(lines[7]).toBe("Ada Approver can't approve Grant writing course: I am away.");
    expect(cantDo.action("Approval")).toBe("Reassign Approval");
    expectWritten(lines, sampleNames);
  });

  it("folds the met conditions into a count (outside O23)", () => {
    const lines = [
      conditionsMet(1, true),
      conditionsMet(3, true),
      conditionsMet(1, false),
      conditionsMet(3, false),
    ];
    expect(lines).toEqual([
      "1 other condition is met.",
      "3 other conditions are met.",
      "The condition is met.",
      "All 3 conditions are met.",
    ]);
    expectWritten(lines, sampleNames);
  });

  it("says a deadline as its day and how far off, never its rule (outside O4)", () => {
    const now = new Date("2026-10-22T15:00:00Z");
    const zone = "America/New_York";
    const lines = [
      plainDue({ dueOn: "2026-11-10" }, now, zone),
      plainDue({ dueOn: "2026-10-23" }, now, zone),
      plainDue({ dueOn: "2026-10-22" }, now, zone),
      plainDue({ dueOn: "2026-10-21" }, now, zone),
      plainDue({ dueOn: "2026-10-20" }, now, zone),
      // An instant is named on the case calendar's day: 03:00 UTC is still the 23rd's evening before.
      plainDue({ dueAt: "2026-10-24T03:00:00Z" }, now, zone),
      plainDue({ dueAt: "2026-10-22T13:00:00Z", overdue: true }, now, zone),
    ] as string[];
    expect(lines).toEqual([
      "Due Tuesday 10 November 2026, in 19 days.",
      "Due tomorrow, Friday 23 October 2026.",
      "Due today, Thursday 22 October 2026.",
      "It was due on Wednesday 21 October 2026, yesterday.",
      "It was due on Tuesday 20 October 2026, 2 days ago.",
      "Due tomorrow, Friday 23 October 2026.",
      "It was due today, Thursday 22 October 2026.",
    ]);
    expect(plainDue({}, now)).toBeUndefined();
    // An email is read later than it is sent, so it names the day alone (docs/api-surface.md, Notices).
    expect(plainDue({ dueOn: "2026-11-10" }, now, zone, false)).toBe(
      "Due Tuesday 10 November 2026.",
    );
    expect(plainDue({ dueOn: "2026-10-20" }, now, zone, false)).toBe(
      "It was due on Tuesday 20 October 2026.",
    );
    expectWritten(lines, sampleNames);
  });
});
