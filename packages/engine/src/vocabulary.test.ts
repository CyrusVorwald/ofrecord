import { bannedPattern, bannedWords, findBannedWord } from "@ofrecord/glossary";
import { describe, expect, it } from "vitest";
import { run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { findings } from "./findings.ts";
import {
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import { actors, at, caseWith, change, decision, document } from "./fixtures/state.ts";
import {
  type HistoryNames,
  type HistorySentenceEntry,
  historySentence,
  historyStateSentence,
  sentenceCommands,
} from "./history-sentence.ts";
import { refusals } from "./refusals.ts";
import { formatDateTime } from "./text.ts";
import { verify } from "./verify.ts";

/** Every sentence the engine can produce is user-facing (docs/glossary.md). */
const banned = bannedWords();
const pattern = bannedPattern(banned);

function sentencesOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) sentencesOf(v, out);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) sentencesOf(v, out);
  return out;
}

describe("vocabulary", () => {
  it("reads the banned list", () => {
    expect(banned.length).toBeGreaterThan(4);
  });

  it("keeps banned words out of every finding", () => {
    const rendered = [
      findings.dependencyCycle("Approval", "Budget review", ["a", "b"]),
      findings.dependencyCycle("Approval", "Approval", ["a"]),
      findings.unknownReference("Approval", "Nobody", "a"),
      findings.unsatisfiable("Approval", "no one is asked to decide it", "a"),
      findings.mandatoryBypass({
        milestone: { id: "m", name: "Approved" },
        requirement: { id: "l", name: "Legal review" },
        enforcement: "mandatory",
      }),
      findings.noFinal(),
      findings.neverSatisfies("Approval", "a"),
      findings.nonHumanJudgement("Approval", "approval", "a"),
      findings.duplicateDocumentRole("Approval", "Quote", "a"),
      findings.sodSelfReference("Approval", "a"),
      findings.sodUnordered({
        requirement: { id: "a", name: "Approval" },
        other: { id: "b", name: "Budget review" },
      }),
      findings.sodUnverified(),
      findings.unreachableMilestone({
        milestone: { id: "m", name: "Reviewed" },
        requirement: { id: "l", name: "Legal review" },
      }),
      findings.milestoneRequiresDiscretionary({
        milestone: { id: "m", name: "Reviewed" },
        requirement: { id: "l", name: "Legal review" },
      }),
      findings.returnEmpty("Approval", "a"),
      findings.returnSelf("Approval", "a"),
      findings.stageMembership("Approval", "a"),
      findings.testTypeMismatch("Approval", "Amount", "text", "a"),
      findings.mandatoryHolds("Legal review", "l"),
      findings.applicabilityExplained(
        "Legal review",
        "Amount is at least 25,000",
        ["Procurement policy"],
        "l",
      ),
      findings.applicabilityExplained("Legal review", "Amount is at least 25,000", [], "l"),
      ...verify(withMilestone("reviewed", { requires: ["documents"] }), references).findings,
      ...verify(withRequirement("documents", { dependsOn: ["budget"] }), references).findings,
    ];
    expect(new Set(rendered.map((f) => f.code)).size).toBe(Object.keys(findings).length);
    for (const f of rendered) expect(findBannedWord(f.message, pattern)).toBeNull();
  });

  it("keeps banned words out of every refusal", () => {
    const rendered = [
      refusals.ended("closed", at(1)),
      refusals.permission("Ana Ruiz", "close this case"),
      refusals.notHuman("System", "Approval"),
      refusals.notEligible("Ana Ruiz", "Approval", "Approver"),
      refusals.notEligible("Ana Ruiz", "Approval"),
      refusals.separationOfDuties("Ana Ruiz", "Quote and justification", "Approval"),
      refusals.unknownRequirement(),
      refusals.removedRequirement("Budget review", at(1)),
      refusals.notWorkable("Approval", "decided", "is already satisfied"),
      refusals.evidenceToward("Approval", "no longer applies"),
      refusals.blocked("Approval", ["Budget review", "the Reviewed milestone"]),
      refusals.unknownOutcome("Approval", "Maybe", ["Approve", "Return"]),
      refusals.rationaleRequired("Return", "Approval"),
      refusals.reasonRequired("waive", "Approval"),
      refusals.evidenceReplaced("Approval"),
      refusals.evidenceUnknown("Approval"),
      refusals.evidenceMissing("Approval", "Submit", ["The quote is missing."]),
      refusals.noPolicyVersion("Procurement policy", "Approval"),
      refusals.unknownDecision(),
      refusals.reconfirmNotNeeded("Approval"),
      refusals.decisionSuperseded("Approval"),
      refusals.waiveBlocked("Approval", ["Budget review"]),
      refusals.mandatoryRemoval("Legal review"),
      refusals.alreadyPresent("Approval"),
      refusals.nameTheRequirement(),
      refusals.notDiscretionary("x"),
      refusals.invalidRequirement(["'x' refers to 'y', which does not exist."]),
      refusals.onBehalfNotAvailable(),
      refusals.reassignNotEligible("Ana Ruiz", "Approval"),
      refusals.reassignNoOne("Approval"),
      refusals.reassignAll("Approval"),
      refusals.reassignNotAllowed("Ana Ruiz", "Approval"),
      refusals.closeBlocked(["Security review"]),
      refusals.unknownAttribute("colour"),
    ];
    expect(new Set(rendered.map((r) => r.code)).size).toBe(Object.keys(refusals).length);
    for (const r of rendered) expect(findBannedWord(r.message, pattern)).toBeNull();
  });

  it("keeps banned words out of evaluations and previews", () => {
    const quote = document(2, "documents", "doc-quote", "v1");
    const states = [
      caseWith(),
      caseWith({ facts: { amount: 100 } }),
      caseWith({
        evidence: [quote],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      caseWith({
        evidence: [quote, document(5, "documents", "doc-quote", "v2")],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      caseWith({
        changes: [
          change(3, { kind: "waived", requirementId: "legal", reason: "Covered." }),
          change(4, { kind: "ended", state: "closed", reason: "Done." }),
        ],
      }),
    ];
    for (const s of states) {
      for (const actor of Object.values(actors)) {
        expect(
          findBannedWord(sentencesOf(evaluate(s, at(80), actor)).join("\n"), pattern),
        ).toBeNull();
      }
    }
    const r = run(
      caseWith(),
      { command: "set-fact", attribute: "amount", value: 10 },
      actors.kim,
      at(9),
    );
    expect(
      findBannedWord(
        sentencesOf(r)
          .filter((x) => x.length > 20)
          .join("\n"),
        pattern,
      ),
    ).toBeNull();
    expect(purchaseRequest.name).toBeDefined();
  });

  it("keeps banned words out of every history sentence", () => {
    const names: HistoryNames = {
      actors: { ana: "Ana Ruiz", kim: "Kim Chen", system: "System" },
      requirements: { legal: "Legal review", budget: "Budget review", security: "Security" },
      milestones: { submitted: "Submitted", approved: "Approved" },
      attributes: { amount: "Amount" },
      outcomes: { d1: "Approve" },
      evidence: { e1: "Quote version 2" },
      values: {
        v1: { attribute: "amount", value: "25,000" },
        v2: { attribute: "amount", value: null },
      },
      processVersions: { pv2: "Purchase request version 2" },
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
      { kind: "waived", requirementId: "legal", reason: "Covered.", ...base },
      { kind: "reopened", requirementId: "legal", reason: "New figures.", ...base },
      ...(["approved", "rejected", "closed"] as const).map((state) => ({
        kind: "ended" as const,
        state,
        ...base,
      })),
    ];
    const rendered: string[] = [];
    for (const command of [...sentenceCommands, "override_veto" as const]) {
      for (const channel of ["web", "email", "api", "system", "import"]) {
        for (const variant of [0, 1]) {
          const entry: HistorySentenceEntry = {
            command,
            process_version_id: variant ? "pv2" : "pv9",
            requirement_id: variant ? "legal" : null,
            decision_id: variant ? "d1" : null,
            attribute_value_id: variant ? "v1" : "v2",
            actor_id: variant ? "kim" : "ghost",
            on_behalf_of_actor_id: variant ? "ana" : null,
            channel,
            reason: variant ? "Covered by the agreement" : null,
            milestones_before: ["submitted", "approved"],
            milestones_after: variant ? ["submitted"] : [],
            open_requirements_after: variant ? ["Legal review"] : [],
            milestone_names_after: variant ? ["Submitted"] : [],
            evidence_ids: variant ? ["e1"] : [],
            detail: {
              changes,
              changed_attributes: variant ? ["amount"] : [],
              reassignment: { actor_ids: variant ? ["ana", "kim"] : null },
            },
          };
          rendered.push(historySentence(entry, names), historyStateSentence(entry, names));
        }
      }
    }
    rendered.push(formatDateTime(at(1)));
    expect(rendered.length).toBe((sentenceCommands.length + 1) * 5 * 2 * 2 + 1);
    for (const sentence of rendered) {
      expect(findBannedWord(sentence, pattern)).toBeNull();
      expect(sentence).not.toMatch(/\u2014/);
    }
  });
});
