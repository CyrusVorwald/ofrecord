import type { ProcessDefinition, Refusal } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { definitionChanges } from "../definition-changes.ts";
import { definitionSentences } from "../definition-sentences.ts";
import { consequence } from "../difference.ts";
import { check, withChecks } from "../fixtures/checks.ts";
import {
  bothDocuments,
  names,
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "../fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decision,
  document,
  newYork,
  reassignment,
  reconfirmation,
} from "../fixtures/state.ts";
import {
  definitionNames,
  expectWritten,
  name,
  renamed,
  sampleNames,
  stateNames,
} from "../fixtures/writing.ts";
import { type HistorySentenceEntry, historySentence } from "../history-sentence.ts";
import { fileTarget } from "../index.ts";
import { storedStatus } from "../projections.ts";
import { refusals } from "../refusals.ts";
import type { Actor, CaseState, Change } from "../state.ts";
import { capitalize } from "../text.ts";
import {
  decisionSentence,
  dueShort,
  dueText,
  explanationWithDue,
  noOneAbleCause,
  pendingOf,
  waitingOnPhrase,
  waitingOnShort,
  whoMayReassign,
} from "./explain.ts";
import { asks, evaluate, sentTo } from "./index.ts";
import { policiesInForce } from "./policies.ts";

/** A case of the purchase request as it asked before wave 7, for the quote and a justification. */
const caseWithBoth = (patch: Parameters<typeof caseWith>[0] = {}) =>
  caseWith({ definition: bothDocuments, ...patch });

const now = at(50);
const status = (state: Parameters<typeof evaluate>[0], id: string) =>
  evaluate(state, now).requirements.find((r) => r.id === id)?.status;
const req = (state: Parameters<typeof evaluate>[0], id: string) =>
  evaluate(state, now).requirements.find((r) => r.id === id);

describe("evaluate", () => {
  it("starts with the submission open and the reviews blocked on it", () => {
    const e = evaluate(caseWith(), now);
    expect(e.requirements.map((r) => [r.id, r.status])).toEqual([
      ["documents", "open"],
      ["budget", "blocked"],
      ["legal", "blocked"],
      ["approval", "blocked"],
    ]);
    expect(e.stages.map((s) => [s.id, s.status])).toEqual([
      ["review", "active"],
      ["decision", "not_entered"],
    ]);
    expect(e.stages.map((s) => s.explanation)).toEqual([
      "The Review stage is active with Quote, Budget review, and Legal review open.",
      "The Decision stage begins at the Reviewed milestone.",
    ]);
    expect(e.milestones.map((m) => [m.id, m.reached])).toEqual([
      ["reviewed", false],
      ["approved", false],
    ]);
    expect(e.ended).toBeUndefined();
    expect(e.blockers).toEqual([
      "Quote is waiting on Ana Ruiz.",
      "Budget review waits for Quote.",
      "Legal review waits for Quote.",
      "The Approved milestone waits for Approval, which waits for the Reviewed milestone.",
    ]);
    // Under the headline, only what it does not say.
    expect(e.whereItStands).toEqual(e.blockers.slice(1));
    expect(e.headline).toBe("Waiting on Ana Ruiz for Quote.");
    expect(e.requirements.map((r) => r.stageId)).toEqual([
      "review",
      "review",
      "review",
      "decision",
    ]);
  });

  it("says once what a milestone waiting for several requirements waits for", () => {
    const e = evaluate(
      caseWith({ decisions: [decision(2, "documents", "ana")] }),
      now,
      undefined,
      "sam",
    );
    expect(e.milestones.find((m) => m.id === "reviewed")?.explanation).toBe(
      "The Reviewed milestone waits for Budget review and Legal review.",
    );
    expect(e.blockers).toEqual([
      "Budget review is waiting on you.",
      "Legal review is waiting on Lee Park.",
      "The Approved milestone waits for Approval, which waits for the Reviewed milestone.",
    ]);
    expect(e.whereItStands).toEqual([
      "The Approved milestone waits for Approval, which waits for the Reviewed milestone.",
    ]);
  });

  it("heads the case with whom it waits on, the reader first, and marks what waits on the reader", () => {
    const reviewing = caseWith({ decisions: [decision(2, "documents", "ana")] });
    expect(evaluate(reviewing, now).headline).toBe(
      "Waiting on Sam Lee for Budget review and on Lee Park for Legal review.",
    );
    const toLee = evaluate(reviewing, now, actors.lee, "lee");
    expect(toLee.headline).toBe(
      "Waiting on you for Legal review and on Sam Lee for Budget review.",
    );
    expect(toLee.waitingOnYou).toEqual(["legal"]);
    const youssef = caseWith({
      ...reviewing,
      names: { ...reviewing.names, actors: { ...reviewing.names.actors, sam: "youssef" } },
    });
    expect(evaluate(youssef, now, undefined, "lee").headline).toBe(
      "Waiting on you for Legal review and on youssef for Budget review.",
    );
    const pool = caseWith({
      ...reviewing,
      eligibility: { ...reviewing.eligibility, budget: [], legal: [] },
    });
    expect(evaluate(pool, now).headline).toBe(
      "No one is currently able to act on Budget review and Legal review.",
    );
    const ended = caseWith({
      changes: [change(2, { kind: "ended", state: "closed", reason: "Done." })],
    });
    const toAna = evaluate(ended, now, actors.ana, "ana");
    expect(toAna).toMatchObject({ headline: null, waitingOnYou: [] });
    expect(toAna.requirements.map((r) => [r.waitingOn, r.whyYouMayAct])).toEqual(
      toAna.requirements.map(() => [[], null]),
    );
  });

  it("says why the reader may act, only to someone asked or able to decide", () => {
    const named: CaseState = {
      ...caseWith(),
      names: { ...caseWith().names, project: "Purchasing" },
    };
    const documents = (state: CaseState, reader?: string) =>
      evaluate(state, now, undefined, reader).requirements.find((r) => r.id === "documents");
    expect(documents(named, "ana")?.whyYouMayAct).toBe(
      "You hold the Requester role in Purchasing.",
    );
    expect(documents(caseWith(), "ana")?.whyYouMayAct).toBe("You hold the Requester role.");
    expect(documents(named, "sam")?.whyYouMayAct).toBeNull();
    expect(documents(named)?.whyYouMayAct).toBeNull();
    const reassigned = caseWith({
      eligibility: { ...caseWith().eligibility, documents: ["ana", "sam"] },
      reassignments: [reassignment(2, "documents", ["sam"])],
    });
    expect(documents(reassigned, "sam")?.whyYouMayAct).toBe("This step was reassigned to you.");
    const members = caseWith({
      definition: withRequirement("documents", { assignment: { members: ["ana@example.org"] } }),
    });
    expect(documents(members, "ana")?.whyYouMayAct).toBe("You are named on this step.");
    const handedBack = caseWith({
      reassignments: [reassignment(2, "documents", ["ana"]), reassignment(3, "documents", null)],
    });
    expect(documents(handedBack, "ana")?.whyYouMayAct).toBe("You hold the Requester role.");
    // Whoever must reconfirm is asked again, and someone not asked is told nothing.
    const quote = document(2, "documents", "doc-quote", "v1");
    const replaced = caseWith({
      evidence: [quote, document(4, "documents", "doc-quote", "v2")],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    const budget = (actor: Actor | undefined, reader: string) =>
      evaluate(replaced, now, actor, reader).requirements.find((r) => r.id === "budget");
    expect(budget(actors.sam, "sam")?.whyYouMayAct).toBe("You hold the Finance role.");
    expect(budget(actors.lee, "lee")?.whyYouMayAct).toBeNull();
    // A reader may act when their actions decide or reconfirm, though no one waits on them; another
    // action, such as a waiver, is no reason.
    const legal = (s: CaseState, actor: Actor) =>
      evaluate(s, now, actor, actor.id).requirements.find((r) => r.id === "legal")?.whyYouMayAct;
    const both = { ...caseWith().eligibility, legal: ["lee", "sam"] };
    const elsewhere = caseWith({
      decisions: [decision(2, "documents", "ana")],
      eligibility: both,
      reassignments: [reassignment(3, "legal", ["sam"])],
    });
    expect(legal(elsewhere, actors.lee)).toBe("You hold the Legal role.");
    expect(legal(elsewhere, actors.kim)).toBeNull();
    const affected = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "legal", "lee"),
        decision(5, "legal", "sam"),
      ],
      eligibility: both,
      factChanges: [{ attribute: "amount", sequence: 4, at: at(4) }],
    });
    expect(req(affected, "legal")?.status).toBe("satisfied");
    expect(legal(affected, actors.lee)).toBe("You hold the Legal role.");
  });

  it("counts a discretionary requirement not yet added as not applicable, for its milestone and its stage", () => {
    const s = caseWith({
      definition: withRequirement("legal", { discretionary: true }),
      decisions: [decision(2, "documents", "ana")],
    });
    const e = evaluate(s, now);
    expect(e.requirements.map((r) => r.id)).not.toContain("legal");
    expect(e.stages.find((x) => x.id === "review")?.open).toEqual(["budget"]);
    const reviewed = evaluate(
      { ...s, decisions: [...s.decisions, decision(3, "budget", "sam")] },
      now,
    );
    expect(reviewed.milestones.find((m) => m.id === "reviewed")?.reached).toBe(true);
  });

  it("names who added or removed a requirement, and no one for a migration", () => {
    const by = (c: Change) => req(caseWith({ changes: [c] }), "legal")?.changedBy;
    expect(by(change(3, { kind: "added", requirementId: "legal", reason: "Large order" }))).toEqual(
      {
        kind: "added",
        actorId: "kim",
        reason: "Large order",
        at: at(3).toISOString(),
      },
    );
    expect(
      by(change(3, { kind: "added", requirementId: "legal", byMigration: true })),
    ).toBeUndefined();
    expect(by(change(3, { kind: "removed", requirementId: "legal" }))).toEqual({
      kind: "removed",
      actorId: "kim",
      at: at(3).toISOString(),
    });
  });

  it("prints an explanation and its deadline as one paragraph", () => {
    expect(
      explanationWithDue({ explanation: "Waiting on you.", dueSentence: "It was due today." }),
    ).toBe("Waiting on you. It was due today.");
    expect(explanationWithDue({ explanation: "Waiting on you.", dueSentence: null })).toBe(
      "Waiting on you.",
    );
  });

  it("gives each outcome whether it needs a reason, and one sentence for the reason field", () => {
    const budget = req(caseWith(), "budget");
    expect(budget?.outcomes).toEqual([
      { name: "Approve", effect: "satisfies", rationaleRequired: false },
      { name: "Return", effect: "returns", rationaleRequired: true },
    ]);
    expect(budget?.reasonHelp).toBe("Needed for Return.");
    expect(req(caseWith(), "documents")?.reasonHelp).toBe("Optional.");
  });

  it("does not apply Legal review below the threshold, and withdraws it once it opened", () => {
    expect(
      status(caseWith({ facts: { amount: 1000 }, openedAt: { documents: at(1) } }), "legal"),
    ).toBe("not_applicable");
    expect(status(caseWith({ facts: { amount: 1000 } }), "legal")).toBe("withdrawn");
    const e = req(caseWith({ facts: { amount: 1000 }, openedAt: { documents: at(1) } }), "legal");
    expect(e?.whyRequired).toBe(
      "Legal review does not apply because Amount is 1,000. It applies only when Amount is at least 25,000.",
    );
  });

  it("explains why a Requirement applies, under the Policy version in force", () => {
    expect(req(caseWith(), "legal")?.whyRequired).toBe(
      "Legal review applies when Amount is at least 25,000, under Procurement policy. Amount is 30,000.",
    );
    expect(req(caseWith(), "budget")?.whyRequired).toBe(
      "Budget review applies to every case, under Procurement policy.",
    );
  });

  it("moves through the Stages as Decisions land and reaches the final Milestone", () => {
    const decided = caseWith({
      decisions: [
        decision(2, "documents", "ana", { outcome: "Submit" }),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
      ],
    });
    const e = evaluate(decided, now);
    expect(e.requirements.map((r) => r.status)).toEqual([
      "satisfied",
      "satisfied",
      "satisfied",
      "open",
    ]);
    expect(e.milestones.find((m) => m.id === "reviewed")?.reached).toBe(true);
    expect(e.stages.map((s) => s.status)).toEqual(["complete", "active"]);
    expect(e.stages.map((s) => s.explanation)).toEqual([
      "The Review stage is complete.",
      "The Decision stage is active with Approval open.",
    ]);
    expect(e.milestones.find((m) => m.id === "reviewed")?.explanation).toBe(
      "The Reviewed milestone has been reached.",
    );
    expect(req(decided, "budget")?.explanation).toBe("Sam Lee chose Approve on 1 May 2026.");
    const approved = caseWith({
      ...decided,
      decisions: [...decided.decisions, decision(5, "approval", "kim")],
    });
    expect(evaluate(approved, now).milestones.find((m) => m.id === "approved")?.reached).toBe(true);
  });

  it("counts distinct deciders under atLeast and reports what remains", () => {
    const two = withRequirement("budget", { satisfiedBy: { atLeast: 2 } });
    const one = caseWith({
      definition: two,
      eligibility: { budget: ["sam", "lee"] },
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "budget", "sam"),
      ],
    });
    expect(status(one, "budget")).toBe("open");
    expect(req(one, "budget")?.remaining).toEqual({
      needed: 2,
      decided: 1,
      pending: 1,
      sentence: "1 of 2 reviews; 1 pending",
    });
    expect(req(one, "documents")?.remaining.sentence).toBe("");
    const both = caseWith({ ...one, decisions: [...one.decisions, decision(5, "budget", "lee")] });
    expect(status(both, "budget")).toBe("satisfied");
    expect(req(both, "budget")?.remaining.pending).toBe(0);
  });

  it("counts on-behalf Decisions by the Actor acted for", () => {
    const two = withRequirement("budget", { satisfiedBy: { atLeast: 2 } });
    const s = caseWith({
      definition: two,
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "budget", "sam", { actorId: "lee" }),
      ],
    });
    expect(req(s, "budget")?.remaining.decided).toBe(1);
    const done = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { actorId: "lee" }),
      ],
    });
    expect(req(done, "budget")?.explanation).toBe(
      "Lee Park chose Approve for Sam Lee on 1 May 2026.",
    );
  });

  it("requires every designated Member under all, and follows eligibility as it changes", () => {
    const all = withRequirement("budget", {
      satisfiedBy: { all: true },
      assignment: { members: ["sam@example.org", "lee@example.org"] },
    });
    const s = caseWith({
      definition: all,
      eligibility: { budget: ["sam", "lee"] },
      decisions: [decision(2, "documents", "ana"), decision(3, "budget", "sam")],
    });
    expect(status(s, "budget")).toBe("open");
    expect(status({ ...s, eligibility: { budget: ["sam"] } }, "budget")).toBe("satisfied");
    expect(status({ ...s, eligibility: { budget: ["sam", "lee", "kim"] } }, "budget")).toBe("open");
    // The current designation counts: Sam decided, then the designation moved to Lee and Kim.
    const moved: CaseState = {
      ...s,
      eligibility: { budget: ["lee", "kim"] },
      decisions: [...s.decisions, decision(4, "budget", "kim")],
    };
    expect(status(moved, "budget")).toBe("open");
    expect(req(moved, "budget")?.remaining.sentence).toBe("1 of 2 reviews; 1 pending");
    expect(req(moved, "budget")?.waitingOn).toEqual(["lee"]);
    const lee = { ...moved, decisions: [...moved.decisions, decision(5, "budget", "lee")] };
    expect(status(lee, "budget")).toBe("satisfied");
  });

  it("excludes barred Actors from the count under all", () => {
    const all = withRequirement("approval", {
      satisfiedBy: { all: true },
      assignment: { members: ["kim@example.org", "ana@example.org"] },
    });
    const s = caseWith({
      definition: all,
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
        decision(5, "approval", "kim"),
      ],
    });
    expect(status(s, "approval")).toBe("satisfied");
    expect(req(s, "approval")?.remaining.needed).toBe(1);
  });

  it("needs reconfirmation when cited Evidence is superseded, and clears when reconfirmed", () => {
    const quote1 = document(2, "documents", "doc-quote", "v1");
    const budget = decision(3, "budget", "sam", { evidenceIds: [quote1.id] });
    const quote2 = document(4, "documents", "doc-quote", "v2");
    const s = caseWith({
      evidence: [quote1, quote2],
      decisions: [decision(2, "documents", "ana"), budget],
      names: { ...caseWith().names, documents: { "doc-quote": "Vendor quote" } },
    });
    const r = req(s, "budget");
    expect(r?.status).toBe("needs_reconfirmation");
    expect(r?.needsReconfirmation[0]?.trigger).toBe(
      "Vendor quote changed after Sam Lee decided Budget review on 1 May 2026.",
    );
    expect(r?.explanation).toBe(
      "Vendor quote changed after Sam Lee decided Budget review on 1 May 2026. Budget review needs to be reconfirmed, or decided again. Waiting on Sam Lee.",
    );
    const reconfirmed = caseWith({
      ...s,
      decisions: [...s.decisions, reconfirmation(5, budget.id, "budget", "sam", [quote2.id])],
    });
    expect(status(reconfirmed, "budget")).toBe("satisfied");
    const again = caseWith({
      ...reconfirmed,
      evidence: [...s.evidence, document(6, "documents", "doc-quote", "v3")],
    });
    expect(status(again, "budget")).toBe("needs_reconfirmation");
  });

  it("leaves a Decision that cited stale but unsuperseded Evidence untouched, and reports the stale item", () => {
    const quote = document(2, "documents", "doc-quote", "v1", { documentCurrentVersionId: "v2" });
    const s = caseWith({
      evidence: [quote],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    expect(status(s, "budget")).toBe("satisfied");
    expect(req(s, "documents")?.evidence.stale).toEqual([
      "The quote changed after it was added to Quote.",
    ]);
  });

  it("reports Evidence that changed at its source as stale and leaves its Decision untouched", () => {
    const quote = document(2, "documents", "doc-quote", "v1", { sourceChanged: true });
    const s = caseWith({
      evidence: [quote],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    expect(status(s, "budget")).toBe("satisfied");
    expect(req(s, "documents")?.evidence.stale).toEqual([
      "The quote changed at its source after it was added to Quote.",
    ]);
    // A newer current Version is the reason given when both apply.
    const both = caseWith({
      evidence: [{ ...quote, documentCurrentVersionId: "v2" }],
    });
    expect(req(both, "documents")?.evidence.stale).toEqual([
      "The quote changed after it was added to Quote.",
    ]);
    // Once a Version fetched after the change is bound, nothing is stale.
    const rebound = caseWith({
      evidence: [quote, document(4, "documents", "doc-quote", "v2")],
    });
    expect(req(rebound, "documents")?.evidence.stale).toEqual([]);
  });

  it("needs reconfirmation after a fact change under reconfirm and not under keep", () => {
    const base = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(3, "legal", "lee")],
      factChanges: [{ attribute: "amount", sequence: 4, at: at(4) }],
    });
    expect(status(base, "legal")).toBe("needs_reconfirmation");
    expect(req(base, "legal")?.needsReconfirmation[0]?.trigger).toBe(
      "Amount changed after Lee Park decided Legal review on 1 May 2026.",
    );
    expect(status(base, "budget")).toBe("open");
    const keep = caseWith({
      ...base,
      definition: { ...purchaseRequest, impact: { onFactChange: "keep" } },
    });
    expect(status(keep, "legal")).toBe("satisfied");
    // A change before the decision, or to an attribute it does not read, is not a trigger.
    const earlier = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(5, "legal", "lee")],
      factChanges: [{ attribute: "amount", sequence: 4, at: at(4) }],
    });
    expect(status(earlier, "legal")).toBe("satisfied");
    const migrated = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(5, "budget", "sam")],
      changes: [change(4, { kind: "migrated", requirementIds: ["budget"], byMigration: true })],
    });
    expect(status(migrated, "budget")).toBe("satisfied");
  });

  it("needs reconfirmation downstream when a direct dependency is reopened, but stays blocked until it holds", () => {
    const s = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(3, "budget", "sam")],
      changes: [
        change(4, { kind: "reopened", requirementId: "documents", reason: "New quote expected." }),
      ],
    });
    expect(status(s, "documents")).toBe("open");
    expect(status(s, "budget")).toBe("blocked");
    expect(req(s, "budget")?.needsReconfirmation[0]?.trigger).toBe(
      "Quote was reopened after Sam Lee decided Budget review on 1 May 2026.",
    );
    expect(req(s, "budget")?.explanation).toBe(
      "Budget review waits for Quote. Quote was reopened after Sam Lee decided Budget review on 1 May 2026. Budget review needs to be reconfirmed, or decided again.",
    );
    const resubmitted = caseWith({
      ...s,
      decisions: [...s.decisions, decision(5, "documents", "ana")],
    });
    expect(status(resubmitted, "budget")).toBe("needs_reconfirmation");
    const keep = caseWith({
      ...resubmitted,
      definition: { ...purchaseRequest, impact: { onDependencyReopen: "keep" } },
    });
    expect(status(keep, "budget")).toBe("satisfied");
    // Waiving a dependency asks nothing of what follows it.
    const waived = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(3, "budget", "sam")],
      changes: [change(4, { kind: "waived", requirementId: "documents", reason: "Covered." })],
    });
    expect(status(waived, "budget")).toBe("satisfied");
  });

  it("blocks the returning Requirement until what it returned is decided again", () => {
    const ret = decision(5, "approval", "kim", {
      outcome: "Return",
      effect: "returns",
      rationale: "Quote is out of date.",
    });
    const s = caseWithBoth({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
        ret,
      ],
      changes: [
        change(5, {
          kind: "returned",
          requirementId: "documents",
          byRequirementId: "approval",
          decisionId: ret.id,
          by: "kim",
        }),
      ],
    });
    expect(status(s, "documents")).toBe("open");
    expect(req(s, "documents")?.explanation).toBe(
      "Waiting on Ana Ruiz. The quote is missing. The justification is missing. Kim Chen returned it from Approval on 1 May 2026: Quote is out of date.",
    );
    expect(status(s, "approval")).toBe("blocked");
    expect(req(s, "approval")?.explanation).toBe(
      "Approval waits for the Reviewed milestone. Kim Chen returned Quote on 1 May 2026, and Approval waits for it to be resubmitted.",
    );
    expect(asks(s, now, actors.kim).get("approval")?.ask).toBe(
      "Approval waits for the Reviewed milestone and Quote to be resubmitted.",
    );
    expect(evaluate(s, now).milestones.find((m) => m.id === "reviewed")?.reached).toBe(false);
    // Resubmission reopens only what the Return named; the reviews that depended on it must reconfirm.
    const resubmitted = caseWithBoth({
      ...s,
      decisions: [...s.decisions, decision(6, "documents", "ana")],
    });
    expect(status(resubmitted, "documents")).toBe("satisfied");
    expect(status(resubmitted, "budget")).toBe("needs_reconfirmation");
    expect(req(resubmitted, "budget")?.explanation).toBe(
      "Quote was returned after Sam Lee decided Budget review on 1 May 2026. Budget review needs to be reconfirmed, or decided again. Waiting on Sam Lee.",
    );
    expect(status(resubmitted, "approval")).toBe("blocked");
    const budgetId = s.decisions[1]?.id as string;
    const legalId = s.decisions[2]?.id as string;
    const reconfirmed = caseWithBoth({
      ...resubmitted,
      decisions: [
        ...resubmitted.decisions,
        reconfirmation(7, budgetId, "budget", "sam"),
        reconfirmation(8, legalId, "legal", "lee"),
      ],
    });
    expect(status(reconfirmed, "approval")).toBe("open");
    expect(evaluate(reconfirmed, now).milestones.find((m) => m.id === "reviewed")?.reached).toBe(
      true,
    );
  });

  it("supersedes the returner's own earlier Decision when it returns", () => {
    const approve = decision(3, "budget", "sam");
    const ret = decision(4, "budget", "sam", {
      outcome: "Return",
      effect: "returns",
      rationale: "Redo.",
    });
    const s = caseWith({
      decisions: [decision(2, "documents", "ana"), approve, ret],
      changes: [
        change(4, {
          kind: "returned",
          requirementId: "documents",
          byRequirementId: "budget",
          decisionId: ret.id,
          by: "sam",
        }),
      ],
    });
    expect(status(s, "budget")).toBe("blocked");
    expect(req(s, "budget")?.satisfiedBy).toEqual([]);
    expect(req(s, "budget")?.needsReconfirmation).toEqual([]);
  });

  it("waives, and a later Return lifts the waiver", () => {
    const waived = caseWith({
      decisions: [decision(2, "documents", "ana")],
      changes: [
        change(3, {
          kind: "waived",
          requirementId: "legal",
          reason: "Covered by the framework agreement.",
          by: "kim",
        }),
      ],
    });
    expect(status(waived, "legal")).toBe("waived");
    expect(req(waived, "legal")?.explanation).toBe(
      "Waived by Kim Chen on 1 May 2026: Covered by the framework agreement.",
    );
    expect(req(waived, "legal")?.waivedBy?.reason).toBe("Covered by the framework agreement.");
    // A waived requirement waits on no one, and tells no one they may act on it.
    expect(req(waived, "legal")?.waitingOn).toEqual([]);
    expect(req(waived, "legal")?.remaining.pending).toBe(0);
    const forLee = evaluate(waived, now, actors.lee, "lee").requirements.find(
      (r) => r.id === "legal",
    );
    expect(forLee?.whyYouMayAct).toBeNull();
    const returned = caseWith({
      ...waived,
      changes: [
        ...waived.changes,
        change(4, {
          kind: "returned",
          requirementId: "legal",
          byRequirementId: "approval",
          decisionId: "x",
        }),
      ],
    });
    expect(status(returned, "legal")).toBe("open");
  });

  it("removes a Requirement as withdrawn and supersedes its Decisions", () => {
    const s = caseWith({
      decisions: [decision(2, "documents", "ana"), decision(3, "budget", "sam")],
      changes: [
        change(4, {
          kind: "removed",
          requirementId: "budget",
          reason: "Not needed for renewals.",
          by: "kim",
        }),
      ],
    });
    const r = req(s, "budget");
    expect(r?.status).toBe("withdrawn");
    expect(r?.satisfiedBy).toEqual([]);
    expect(r?.whyRequired).toBe(
      "Budget review was removed by Kim Chen on 1 May 2026: Not needed for renewals.",
    );
    expect(evaluate(s, now).milestones.find((m) => m.id === "reviewed")?.blockedBy).toEqual([
      "legal",
    ]);
  });

  it("adds a Requirement that blocks the final Milestone until satisfied", () => {
    const s = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
        decision(5, "approval", "kim"),
      ],
      changes: [
        change(6, {
          kind: "added",
          requirementId: "security",
          reason: "Vendor handles data.",
          spec: {
            id: "security",
            name: "Security review",
            kind: "review",
            satisfiedBy: { any: true },
            assignment: { role: "Legal" },
          },
          by: "kim",
        }),
      ],
      eligibility: { ...caseWith().eligibility, security: ["lee"] },
      openedAt: { ...caseWith().openedAt, security: at(6) },
    });
    const e = evaluate(s, now);
    expect(e.requirements.at(-1)?.status).toBe("open");
    expect(e.requirements.at(-1)?.origin).toBe("added");
    expect(e.requirements.at(-1)?.whyRequired).toBe(
      "Security review was added by Kim Chen on 1 May 2026: Vendor handles data.",
    );
    expect(e.milestones.find((m) => m.id === "approved")).toMatchObject({
      reached: false,
      blockedBy: ["security"],
    });
    expect(e.milestones.find((m) => m.id === "reviewed")?.reached).toBe(true);
  });

  it("adds a nudge that asks someone to act and holds no Milestone (wave 4)", () => {
    const s = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
        decision(5, "approval", "kim"),
      ],
      changes: [
        change(6, {
          kind: "added",
          requirementId: "delivery-failed-1",
          reason: "Ada Approver's notice bounced.",
          spec: {
            id: "delivery-failed-1",
            name: "Delivery failed: Approval",
            kind: "acknowledgement",
            satisfiedBy: { any: true },
            assignment: { role: "Finance" },
            nudge: true,
          },
          by: "kim",
        }),
      ],
      eligibility: { ...caseWith().eligibility, "delivery-failed-1": ["sam"] },
      openedAt: { ...caseWith().openedAt, "delivery-failed-1": at(6) },
    });
    const e = evaluate(s, now);
    expect(e.requirements.at(-1)).toMatchObject({ status: "open", waitingOn: ["sam"] });
    expect(e.milestones.find((m) => m.id === "approved")).toMatchObject({
      reached: true,
      blockedBy: [],
    });
  });

  it("reports deadlines and overdue work", () => {
    const s = caseWith({ decisions: [decision(2, "documents", "ana")] });
    const r = req(s, "budget");
    expect(r?.dueAt).toBe(at(1 + 72).toISOString());
    expect(r?.overdue).toBe(false);
    const due = evaluate(s, at(73)).requirements.find((x) => x.id === "budget");
    expect([due?.overdue, due?.dueSentence]).toEqual([false, "It is due on 4 May 2026."]);
    const late = evaluate(s, at(80)).requirements.find((x) => x.id === "budget");
    expect(late?.overdue).toBe(true);
    expect(late?.dueSentence).toBe("It was due today.");
    expect(late?.explanation).toBe("Waiting on Sam Lee.");
    // Days are counted between calendar days, never in 24-hour blocks: due 4 May 10:00 UTC, read
    // 5 May 00:00 it was due a day ago, and 6 May 09:00, two.
    const dueSentence = (state: CaseState, hours: number) =>
      evaluate(state, at(hours)).requirements.find((x) => x.id === "budget")?.dueSentence;
    expect(dueSentence(s, 87)).toBe("It was due 1 day ago.");
    expect(dueSentence(s, 120)).toBe("It was due 2 days ago.");
    // In New York, 5 May 03:00 UTC is still 4 May.
    expect(dueSentence({ ...s, calendar: newYork }, 90)).toBe("It was due today.");
    expect(dueSentence({ ...s, calendar: newYork }, 91)).toBe("It was due 1 day ago.");
    expect(r?.dueSentence).toBe("It is due on 4 May 2026.");
    const done = evaluate(
      caseWith({ ...s, decisions: [...s.decisions, decision(3, "budget", "sam")] }),
      at(80),
    );
    expect(done.requirements.find((x) => x.id === "budget")?.overdue).toBe(false);
  });

  it("bars a decider named by a separation-of-duties rule and says why", () => {
    const s = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
      ],
    });
    const r = req(s, "approval");
    expect(r?.eligible).toEqual(["kim"]);
    expect(r?.barred).toEqual([
      {
        actorId: "ana",
        reason: "Ana Ruiz cannot decide Approval because they decided Quote.",
      },
    ]);
    expect(r?.waitingOn).toEqual(["kim"]);
    expect(r?.explanation).toBe("Waiting on Kim Chen.");
  });

  it("bars whoever returned a Requirement it must be decided apart from", () => {
    const ret = decision(3, "budget", "sam", { outcome: "Return", effect: "returns" });
    const s = caseWith({
      definition: withRequirement("approval", { distinctFrom: ["budget"] }),
      eligibility: { ...caseWith().eligibility, approval: ["kim", "sam"] },
      decisions: [
        decision(2, "documents", "ana"),
        ret,
        decision(4, "documents", "ana"),
        decision(5, "budget", "lee"),
        decision(6, "legal", "lee"),
      ],
      changes: [
        change(3, {
          kind: "returned",
          requirementId: "documents",
          byRequirementId: "budget",
          decisionId: ret.id,
          by: "sam",
        }),
      ],
    });
    expect(req(s, "approval")?.barred).toContainEqual({
      actorId: "sam",
      reason: "Sam Lee cannot decide Approval because they decided Budget review.",
    });
  });

  it("calls the reader you, first among those it waits on, and names everyone for no reader", () => {
    const reviewed = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
      ],
    });
    const toAna = evaluate(reviewed, now, undefined, "ana");
    expect(toAna.requirements.find((r) => r.id === "approval")?.barred[0]?.reason).toBe(
      "You cannot decide Approval because you decided Quote.",
    );
    expect(toAna.requirements.find((r) => r.id === "documents")?.explanation).toBe(
      "You chose Approve on 1 May 2026.",
    );
    const toKim = evaluate(reviewed, now, undefined, "kim");
    expect(toKim.requirements.find((r) => r.id === "approval")?.explanation).toBe(
      "Waiting on you.",
    );
    const both = caseWith({
      ...reviewed,
      eligibility: { ...reviewed.eligibility, approval: ["kim", "lee"] },
    });
    expect(
      evaluate(both, now, undefined, "lee").requirements.find((r) => r.id === "approval")
        ?.explanation,
    ).toBe("Waiting on you or Kim Chen.");
    expect(req(both, "approval")?.explanation).toBe("Waiting on Kim Chen or Lee Park.");
    // Where each of them must still decide, "and"; where one more decision settles it, "or".
    const each = (satisfiedBy: { all: true } | { atLeast: number }) =>
      req(
        caseWith({ ...both, definition: withRequirement("approval", { satisfiedBy }) }),
        "approval",
      )?.explanation;
    expect(each({ all: true })).toBe(
      "Waiting on Kim Chen and Lee Park. 0 of 2 approvals; 2 pending.",
    );
    expect(each({ atLeast: 2 })).toBe(
      "Waiting on Kim Chen and Lee Park. 0 of 2 approvals; 2 pending.",
    );
    expect(each({ atLeast: 1 })).toBe("Waiting on Kim Chen or Lee Park.");
  });

  it("names who is waiting under a Role policy and after a reassignment", () => {
    expect(req(caseWith(), "documents")?.explanation).toContain("Waiting on Ana Ruiz.");
    // A pool that asks no one says so, as an unfilled members policy does.
    const role = caseWith({ eligibility: { ...caseWith().eligibility, documents: [] } });
    expect(req(role, "documents")?.explanation).toContain(
      "No one is currently able to act on this.",
    );
    const re = caseWith({
      eligibility: { ...caseWith().eligibility, documents: ["ana", "sam"] },
      reassignments: [reassignment(2, "documents", ["sam"])],
    });
    expect(req(re, "documents")?.waitingOn).toEqual(["sam"]);
    const nobody = caseWith({
      definition: withRequirement("documents", { assignment: { members: ["x@example.org"] } }),
      eligibility: { ...caseWith().eligibility, documents: [] },
    });
    expect(req(nobody, "documents")?.explanation).toContain(
      "No one is currently able to act on this.",
    );
  });

  it("ends a reassignment at its Requirement's reopening or removal, and at nothing else", () => {
    const quote = document(2, "documents", "doc-quote", "v1", { documentTypeSlug: "quote" });
    const justification = document(3, "documents", "doc-just", "v1", {
      documentTypeSlug: "justification",
    });
    const base = caseWith({
      evidence: [quote, justification],
      decisions: [decision(4, "documents", "ana", { outcome: "Submit" })],
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
      reassignments: [reassignment(5, "budget", ["lee"])],
      lastSequence: 5,
    });
    const asked = (s: CaseState) => req(s, "budget")?.waitingOn;
    const unrelated = change(6, { kind: "reopened", requirementId: "legal", reason: "Recheck." });
    expect(asked({ ...base, changes: [unrelated], lastSequence: 6 })).toEqual(["lee"]);
    const sentBack = change(6, {
      kind: "returned",
      requirementId: "budget",
      byRequirementId: "approval",
      decisionId: "d-back",
    });
    expect(asked({ ...base, changes: [sentBack], lastSequence: 6 })).toEqual(["lee"]);
    const reopened = change(6, { kind: "reopened", requirementId: "budget", reason: "Recheck." });
    expect(asked({ ...base, changes: [reopened], lastSequence: 6 })).toEqual(["sam", "lee"]);
    const removed = change(6, { kind: "removed", requirementId: "budget" });
    const back = change(7, { kind: "added", requirementId: "budget" });
    expect(asked({ ...base, changes: [removed, back], lastSequence: 7 })).toEqual(["sam", "lee"]);
  });

  it("lists what a submission needs and what is missing", () => {
    const r = req(caseWithBoth(), "documents");
    expect(r?.evidence.needs).toEqual(["quote", "justification"]);
    expect(r?.evidence.missing).toEqual(["The quote is missing.", "The justification is missing."]);
    expect(r?.explanation).toBe(
      "Waiting on Ana Ruiz. The quote is missing. The justification is missing.",
    );
    const withQuote = caseWithBoth({ evidence: [document(2, "documents", "doc-quote", "v1")] });
    expect(req(withQuote, "documents")?.evidence.missing).toEqual([
      "The justification is missing.",
    ]);
    expect(req(withQuote, "documents")?.explanation).toBe(
      "Waiting on Ana Ruiz. The justification is missing.",
    );
    const withBoth = caseWithBoth({
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(3, "documents", "doc-why", "v1", { documentTypeSlug: "justification" }),
      ],
    });
    expect(req(withBoth, "documents")?.explanation).toBe("Waiting on Ana Ruiz.");
  });

  it("explains a requirement that does not apply, no longer applies, was removed, or needs more decisions", () => {
    const explained = (s: CaseState) =>
      Object.fromEntries(evaluate(s, now).requirements.map((r) => [r.id, r.explanation]));
    const { legal: _opened, ...openedAt } = caseWith().openedAt;
    expect(explained(caseWith({ facts: { amount: 100 }, openedAt })).legal).toBe(
      "Legal review does not apply to this case.",
    );
    expect(explained(caseWith({ facts: { amount: 100 } })).legal).toBe(
      "Legal review no longer applies.",
    );
    const submitted = caseWith({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
    });
    const removed = caseWith({
      ...submitted,
      changes: [change(4, { kind: "removed", requirementId: "budget", reason: "Renewal." })],
    });
    expect(explained(removed).budget).toBe("Budget review was removed.");
    expect(req(removed, "budget")?.changedBy).toEqual({
      kind: "removed",
      actorId: "kim",
      reason: "Renewal.",
      at: at(4).toISOString(),
    });
    expect(req(submitted, "budget")?.changedBy).toBeUndefined();
    const two = caseWith({
      ...submitted,
      definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
      decisions: [...submitted.decisions, decision(4, "budget", "sam")],
    });
    expect(explained(two).budget).toBe("Waiting on Lee Park. 1 of 2 reviews; 1 pending.");
  });

  it("says a stage with nothing open is active, and a final milestone waiting for several requirements names each", () => {
    const signOff = caseWith({
      definition: {
        ...purchaseRequest,
        stages: [
          ...(purchaseRequest.stages ?? []),
          { id: "sign-off", name: "Sign-off", requirements: [], completesAt: "approved" },
        ],
        milestones: purchaseRequest.milestones.map((m) =>
          m.id === "approved" ? { ...m, requires: ["approval", "budget"] } : m,
        ),
      },
    });
    const e = evaluate(signOff, now);
    expect(e.stages.find((s) => s.id === "sign-off")?.explanation).toBe(
      "The Sign-off stage is active.",
    );
    expect(e.blockers).toEqual([
      "Quote is waiting on Ana Ruiz.",
      "Budget review waits for Quote.",
      "Legal review waits for Quote.",
      "Approval waits for the Reviewed milestone.",
      "The Approved milestone waits for Approval and Budget review.",
    ]);
  });

  it("says why a requirement is on the case: added, removed, for every case, or which test fails", () => {
    const added = caseWith({
      definition: {
        ...purchaseRequest,
        requirements: [
          ...purchaseRequest.requirements,
          {
            id: "insurance",
            name: "Insurance check",
            kind: "acknowledgement",
            satisfiedBy: { any: true },
            assignment: { role: "Finance" },
            description: "Covers the vendor.",
          },
        ],
      },
      changes: [change(4, { kind: "added", requirementId: "insurance", reason: "Insurer asks" })],
    });
    expect(req(added, "insurance")?.whyRequired).toBe(
      "Insurance check was added by Kim Chen on 1 May 2026: Insurer asks. Covers the vendor.",
    );
    const removed = caseWith({
      changes: [change(4, { kind: "removed", requirementId: "budget", reason: "Renewal." })],
    });
    expect(req(removed, "budget")?.whyRequired).toBe(
      "Budget review was removed by Kim Chen on 1 May 2026: Renewal.",
    );
    expect(req(caseWith(), "documents")?.whyRequired).toBe("Quote applies to every case.");
    const twoTests = caseWith({
      facts: { amount: 30000, vendor: "Acme" },
      definition: withRequirement("legal", {
        appliesWhen: {
          all: [
            { attribute: "amount", is: [{ op: ">=", value: 25000 }] },
            { attribute: "vendor", is: ["Initech"] },
          ],
        },
      }),
    });
    expect(req(twoTests, "legal")?.whyRequired).toBe(
      "Legal review does not apply because vendor is Acme. It applies only when Amount is at least 25,000 and vendor is Initech.",
    );
    expect(evaluate(caseWith(), now).waitingOnYou).toEqual([]);
  });

  it("says who returned a requirement, what a stale item changed, and why each barred person is barred", () => {
    const ret = decision(5, "approval", "kim", {
      outcome: "Return",
      effect: "returns",
      rationale: "Old quote.",
    });
    const returned = caseWithBoth({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
        ret,
      ],
      changes: [
        change(5, {
          kind: "returned",
          requirementId: "documents",
          byRequirementId: "approval",
          decisionId: ret.id,
        }),
      ],
    });
    expect([
      req(returned, "documents")?.explanation,
      req(returned, "approval")?.explanation,
    ]).toEqual([
      "Waiting on Ana Ruiz. The justification is missing. Kim Chen returned it from Approval on 1 May 2026: Old quote.",
      "Approval waits for the Reviewed milestone. Kim Chen returned Quote on 1 May 2026, and Approval waits for it to be resubmitted.",
    ]);
    expect(evaluate(returned, now).blockers.at(-1)).toBe(
      "The Approved milestone waits for Approval, which waits for the Reviewed milestone and Quote to be resubmitted.",
    );
    // Once resubmitted, it no longer says who returned it.
    const again = {
      ...returned,
      decisions: [...returned.decisions, decision(6, "documents", "ana")],
    };
    expect(req(again, "documents")?.explanation).toBe("Ana Ruiz chose Approve on 1 May 2026.");
    const stale = document(2, "documents", "doc-quote", "v1", { documentCurrentVersionId: "v2" });
    expect(
      req(
        caseWithBoth({ evidence: [stale], decisions: [decision(2, "documents", "ana")] }),
        "documents",
      )?.explanation,
    ).toBe("Ana Ruiz chose Approve on 1 May 2026. The quote changed after it was added to Quote.");
    const barred = caseWithBoth({
      definition: withRequirement("approval", { distinctFrom: ["budget", "documents"] }),
      eligibility: { ...caseWithBoth().eligibility, approval: ["kim", "sam", "ana"] },
      decisions: [decision(2, "budget", "sam"), decision(3, "documents", "ana")],
    });
    expect(req(barred, "approval")?.barred.map((b) => b.actorId)).toEqual(["ana", "sam"]);
  });

  it("says what blocks the case through each requirement it waits on, each once", () => {
    const blockers = (s: CaseState) => evaluate(s, now).blockers;
    const nobody = caseWith({ eligibility: { ...caseWith().eligibility, documents: [] } });
    expect(blockers(nobody)[0]).toBe("No one is currently able to act on Quote.");
    // The headline says no one can act on it, so Where it stands leads with what waits behind it.
    expect(evaluate(nobody, now).whereItStands).toEqual(blockers(nobody).slice(1));
    const onlyBudget = caseWith({
      definition: {
        ...purchaseRequest,
        stages: [],
        milestones: [{ id: "approved", name: "Approved", requires: ["budget"], final: "approved" }],
      },
    });
    expect(blockers(onlyBudget)).toEqual([
      "Quote is waiting on Ana Ruiz.",
      "The Approved milestone waits for Budget review, which waits for Quote.",
    ]);
    const twoFinals = caseWith({
      definition: {
        ...purchaseRequest,
        milestones: [
          ...purchaseRequest.milestones,
          { id: "closed", name: "Closed", requires: ["approval"], final: "closed" },
        ],
      },
    });
    expect(blockers(twoFinals).at(-1)).toBe("The Closed milestone waits for Approval.");
  });

  it("counts the current items toward an evidence minimum", () => {
    const minimum = (min: number, evidence: CaseState["evidence"]) =>
      req(
        caseWith({
          definition: withRequirement("budget", { requires: { evidence: { min } } }),
          evidence,
        }),
        "budget",
      )?.evidence;
    const memo = document(2, "budget", "memo", "m1");
    expect(minimum(3, [memo])).toMatchObject({
      needs: ["at least 3 pieces of evidence"],
      missing: ["2 more pieces of evidence are missing."],
    });
    // A superseded item and one toward another requirement do not count.
    const replaced = document(3, "budget", "memo", "m2");
    expect(minimum(2, [memo, replaced, document(4, "legal", "plan", "p1")])).toMatchObject({
      needs: ["at least 2 pieces of evidence"],
      missing: ["1 more piece of evidence is missing."],
    });
    expect(minimum(1, [memo])).toMatchObject({
      needs: ["at least 1 piece of evidence"],
      missing: [],
    });
  });

  it("lists the document types a requirement accepts, those still missing first, and the document each replaces", () => {
    expect(req(caseWithBoth(), "documents")?.evidence.accepts).toEqual([
      { slug: "quote", name: "Quote", missing: true, returned: false, replaces: null },
      {
        slug: "justification",
        name: "Justification",
        missing: true,
        returned: false,
        replaces: null,
      },
    ]);
    const withQuote = caseWithBoth({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      names: { ...caseWithBoth().names, documents: { "doc-quote": "Desk quote" } },
    });
    expect(req(withQuote, "documents")?.evidence.accepts).toEqual([
      {
        slug: "justification",
        name: "Justification",
        missing: true,
        returned: false,
        replaces: null,
      },
      {
        slug: "quote",
        name: "Quote",
        missing: false,
        returned: false,
        replaces: {
          id: "doc-quote",
          name: "Desk quote",
          sentence: "Any quote added becomes a new version of Desk quote.",
        },
      },
    ]);
    expect(req(caseWithBoth(), "budget")?.evidence.accepts).toEqual([]);
    // An entry without a role counts a document in any role; a type is short while any entry is.
    const inRole = caseWithBoth({
      evidence: [document(2, "documents", "doc-quote", "v1", { role: "primary" })],
    });
    expect(req(inRole, "documents")?.evidence.missing).toEqual(["The justification is missing."]);
    const twoRoles = caseWithBoth({
      definition: withRequirement("documents", {
        requires: {
          documents: [
            { type: "quote", role: "first quote" },
            { type: "quote", role: "second quote" },
          ],
        },
      }),
      evidence: [document(2, "documents", "doc-b", "v1", { role: "second quote" })],
    });
    expect(req(twoRoles, "documents")?.evidence.accepts).toMatchObject([
      { slug: "quote", missing: true },
    ]);
    // Only the replaced item is said to be replaced.
    const replaced = caseWithBoth({
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(3, "documents", "doc-quote", "v2"),
        document(4, "documents", "doc-why", "v1", { documentTypeSlug: "justification" }),
      ],
    });
    expect(req(replaced, "documents")?.evidence.superseded).toEqual([
      "The quote was replaced by a newer version.",
    ]);
  });

  it("lowers a type's name unless it begins with two capitals, and guesses no article for it", () => {
    const types = { nda: "NDA", sow: "SOW", guide: "User guide", quote: "Quote" };
    const slugs = Object.keys(types);
    const definition = withRequirement("documents", {
      requires: { documents: slugs.map((type) => ({ type })) },
    });
    const names = {
      ...caseWith().names,
      documentTypes: types,
      documents: Object.fromEntries(slugs.map((t) => [`doc-${t}`, `Our ${t}`])),
    };
    expect(req(caseWith({ definition, names }), "documents")?.evidence.missing).toEqual([
      "The NDA is missing.",
      "The SOW is missing.",
      "The user guide is missing.",
      "The quote is missing.",
    ]);
    const evidence = slugs.map((t, i) =>
      document(i + 2, "documents", `doc-${t}`, "v1", { documentTypeSlug: t }),
    );
    const full = caseWith({ definition, names, evidence });
    expect(req(full, "documents")?.evidence.accepts.map((t) => t.replaces?.sentence)).toEqual([
      "Any NDA added becomes a new version of Our nda.",
      "Any SOW added becomes a new version of Our sow.",
      "Any user guide added becomes a new version of Our guide.",
      "Any quote added becomes a new version of Our quote.",
    ]);
    const budgetOnly = withRequirement("documents", {
      requires: { documents: [{ type: "budget" }] },
    });
    const refused = caseWith({ definition: budgetOnly, names });
    // The type's name as running text lowers it, so these stay literal (the lowering is the subject).
    expect(slugs.map((t) => (fileTarget(refused, "documents", t) as Refusal).message)).toEqual([
      "Quote asks for no NDA.",
      "Quote asks for no SOW.",
      "Quote asks for no user guide.",
      "Quote asks for no quote.",
    ]);
  });

  it("puts a file in the first entry of its type still short, else as a new version of the latest document bound in the first not archived", () => {
    const twoQuotes = withRequirement("documents", {
      requires: {
        documents: [
          { type: "quote", role: "first quote" },
          { type: "quote", role: "second quote" },
        ],
      },
    });
    const first = document(2, "documents", "doc-a", "v1", { role: "first quote" });
    expect(fileTarget(caseWith({ definition: twoQuotes }), "documents", "quote")).toEqual({
      role: "first quote",
    });
    expect(
      fileTarget(caseWith({ definition: twoQuotes, evidence: [first] }), "documents", "quote"),
    ).toEqual({ role: "second quote" });
    const second = document(3, "documents", "doc-b", "v1", { role: "second quote" });
    const latest = document(4, "documents", "doc-c", "v1", { role: "first quote" });
    const full = caseWith({ definition: twoQuotes, evidence: [first, second, latest] });
    expect(fileTarget(full, "documents", "quote")).toEqual({
      role: "first quote",
      replaces: { documentId: "doc-c", name: "the quote" },
    });
    const archived = caseWith({
      definition: twoQuotes,
      evidence: [first, second, { ...latest, documentArchived: true }],
    });
    expect(fileTarget(archived, "documents", "quote")).toMatchObject({
      replaces: { documentId: "doc-a" },
    });
    const allArchived = caseWith({
      evidence: [document(2, "documents", "doc-a", "v1", { documentArchived: true })],
    });
    expect(fileTarget(allArchived, "documents", "quote")).toEqual({});
    expect(fileTarget(caseWith(), "documents", "budget")).toEqual(
      refusals.typeNotNeeded("Quote", "budget"),
    );
    expect(fileTarget(caseWith(), "budget", "quote")).toEqual(
      refusals.typeNotNeeded("Budget review", "quote"),
    );
    // Only current items toward the requirement fill an entry.
    expect(
      fileTarget(
        caseWith({ evidence: [document(2, "budget", "doc-x", "v1")] }),
        "documents",
        "quote",
      ),
    ).toEqual({});
    const twoVersions = caseWith({
      definition: withRequirement("documents", {
        requires: { documents: [{ type: "quote", min: 2 }] },
      }),
      evidence: [document(2, "documents", "doc-a", "v1"), document(3, "documents", "doc-a", "v2")],
    });
    expect(fileTarget(twoVersions, "documents", "quote")).toEqual({});
    expect(fileTarget(caseWith(), "nowhere", "quote")).toEqual(refusals.unknownRequirement());
  });

  it("offers adding a file toward a workable requirement that asks for documents, to the person it asks and those who manage the route", () => {
    const addFile = (s: CaseState, actor: Actor, id: string) =>
      evaluate(s, now, actor).actions.some(
        (a) => a.command === "add-evidence" && a.requirementId === id,
      );
    expect(addFile(caseWith(), actors.ana, "documents")).toBe(true);
    expect(addFile(caseWith(), actors.ana, "budget")).toBe(false);
    expect(addFile(caseWith(), actors.system, "documents")).toBe(false);
    // A reviewer and an approver who may write are not offered the requester's documents.
    expect(addFile(caseWith(), actors.sam, "documents")).toBe(false);
    const approver = { ...actors.kim, permissions: actors.ana.permissions };
    expect(addFile(caseWith(), approver, "documents")).toBe(false);
    expect(addFile(caseWith(), actors.kim, "documents")).toBe(true);
    const submitted = caseWith({ decisions: [decision(2, "documents", "ana")] });
    expect(addFile(submitted, actors.ana, "documents")).toBe(false);
    const legalAsks = withRequirement("legal", { requires: { documents: [{ type: "budget" }] } });
    expect(addFile(caseWith({ definition: legalAsks }), actors.lee, "legal")).toBe(true);
    expect(addFile(caseWith({ definition: legalAsks }), actors.ana, "legal")).toBe(false);
    expect(
      addFile(caseWith({ definition: legalAsks, facts: { amount: 1000 } }), actors.lee, "legal"),
    ).toBe(false);
    const ended = caseWith({ changes: [change(9, { kind: "ended", state: "closed", by: "kim" })] });
    expect(addFile(ended, actors.ana, "documents")).toBe(false);
  });

  it("reports an ended Case from the recorded change and offers only its reopening to route", () => {
    const s = caseWith({ changes: [change(9, { kind: "ended", state: "rejected", by: "kim" })] });
    const e = evaluate(s, now, actors.kim);
    expect(e.ended).toMatchObject({ state: "rejected" });
    expect(e.blockers).toEqual(["This case ended on 1 May 2026 as rejected."]);
    expect(e.actions).toEqual([{ command: "reopen-case", authority: "route" }]);
    expect(evaluate(s, now, actors.ana).actions).toEqual([]);
    expect(e.stages.map((x) => [x.status, x.explanation])).toEqual([
      ["ended", "The case ended before the Review stage was complete."],
      ["ended", "The case ended before the Decision stage was complete."],
    ]);
  });

  it("says a requirement ended with the case, not whom it waits on or what it still needs", () => {
    const s = caseWith({ changes: [change(9, { kind: "ended", state: "closed", by: "kim" })] });
    const documents = evaluate(s, now, actors.ana, "ana").requirements.find(
      (r) => r.id === "documents",
    );
    expect(documents).toMatchObject({
      status: "ended",
      explanation: "Quote ended with the case.",
      waitingOn: [],
      evidence: { missing: [] },
    });
  });

  it("ends what was still open with the case, and keeps what was satisfied or waived", () => {
    const s = caseWith({
      evidence: [document(2, "documents", "doc-quote", "v1")],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      changes: [
        change(4, { kind: "waived", requirementId: "legal", reason: "Covered" }),
        change(5, { kind: "ended", state: "closed", by: "kim" }),
      ],
    });
    const e = evaluate(s, now);
    expect(e.requirements.map((r) => [r.id, r.status, storedStatus(r.status)])).toEqual([
      ["documents", "satisfied", "satisfied"],
      ["budget", "ended", "open"],
      ["legal", "waived", "waived"],
      ["approval", "ended", "open"],
    ]);
    expect(req(s, "budget")).toMatchObject({
      explanation: "Budget review ended with the case.",
      overdue: false,
      dueSentence: null,
    });
    expect(e.stages.map((x) => [x.status, x.open])).toEqual([
      ["ended", []],
      ["ended", []],
    ]);
  });

  it("offers no removal or waiver of a requirement still waiting, as the command refuses it", () => {
    const offered = (s: CaseState, id: string) =>
      evaluate(s, now, actors.kim)
        .actions.filter((a) => a.requirementId === id)
        .map((a) => a.command);
    // Approval waits for the Reviewed milestone; budget is open once the documents are decided.
    expect(offered(caseWith(), "approval")).not.toContain("remove-requirement");
    expect(offered(caseWith(), "approval")).not.toContain("waive-requirement");
    const submitted = caseWith({ decisions: [decision(2, "documents", "ana")] });
    expect(offered(submitted, "budget")).toEqual(
      expect.arrayContaining(["remove-requirement", "waive-requirement"]),
    );
  });

  it("offers remind to whoever started the case and to a manager, never to another person", () => {
    const s = caseWith({ submitterId: "ana", decisions: [decision(2, "documents", "ana")] });
    const reminds = (actor: Actor) =>
      evaluate(s, now, actor)
        .actions.filter((a) => a.command === "remind")
        .map((a) => [a.requirementId, a.authority]);
    expect(reminds(actors.ana)).toContainEqual(["budget", "project.read"]);
    expect(reminds(actors.kim)).toContainEqual(["budget", "assignments.manage"]);
    expect(reminds(actors.sam)).toEqual([]);
    // Never on a requirement that is done.
    expect(reminds(actors.kim).map(([id]) => id)).not.toContain("documents");
    // Nor on one no one can act on, since a reminder would reach no one.
    const unstaffed = caseWith({
      submitterId: "ana",
      decisions: [decision(2, "documents", "ana")],
      eligibility: { ...caseWith().eligibility, budget: [] },
    });
    const ids = evaluate(unstaffed, now, actors.kim)
      .actions.filter((a) => a.command === "remind")
      .map((a) => a.requirementId);
    expect(ids).not.toContain("budget");
  });

  it("says a pool of several roles once, in code-unit order, whatever order the roles came in", () => {
    const waiting = {
      actorIds: [],
      roles: ["Finance", "Approver"],
      poolAsksReader: false,
      actors: {},
    };
    expect(waitingOnPhrase(waiting)).toBe("waiting on anyone with the Approver or Finance role");
    expect(waitingOnShort(waiting)).toBe("Approver or Finance role");
  });

  it("lists the actions an Actor may take", () => {
    const s = caseWith({ decisions: [decision(2, "documents", "ana")] });
    const sam = evaluate(s, now, actors.sam).actions;
    expect(sam).toContainEqual({
      command: "decide",
      requirementId: "budget",
      outcomes: ["Approve", "Return"],
      authority: "eligibility",
    });
    expect(sam.find((a) => a.command === "waive-requirement")).toBeUndefined();
    expect(sam.slice(0, 2)).toEqual([{ command: "add-evidence" }, { command: "set-fact" }]);
    const reader: Actor = { id: "sam", kind: "member", permissions: ["project.read"] };
    expect(evaluate(s, now, reader).actions).toEqual([]);
    const kim = evaluate(s, now, actors.kim).actions;
    expect(
      kim.filter((a) => a.command === "reopen-requirement").map((a) => a.requirementId),
    ).toEqual(["documents"]);
    const unadded = caseWith({
      ...s,
      definition: withRequirement("legal", { discretionary: true }),
    });
    expect(
      evaluate(unadded, now, actors.kim).actions.filter(
        (a) => a.requirementId === "legal" && a.command !== "add-requirement",
      ),
    ).toEqual([]);
    expect(kim).toContainEqual({
      command: "waive-requirement",
      requirementId: "budget",
      authority: "waive",
    });
    expect(kim).toContainEqual({
      command: "reopen-requirement",
      requirementId: "documents",
      authority: "route",
    });
    expect(kim).toContainEqual({ command: "close-case", authority: "route" });
    expect(kim).toContainEqual({ command: "migrate-case", authority: "route" });
    expect(kim).toContainEqual({
      command: "remove-requirement",
      requirementId: "budget",
      authority: "route",
    });
    expect(kim).toContainEqual({
      command: "reassign",
      requirementId: "budget",
      authority: "assignments.manage",
    });
    expect(sam.find((a) => a.command === "reassign")).toBeUndefined();
    const assignee = caseWith({
      ...s,
      definition: withRequirement("budget", { reassignableByAssignee: true }),
    });
    expect(evaluate(assignee, now, actors.sam).actions).toContainEqual({
      command: "reassign",
      requirementId: "budget",
      authority: "assignee",
    });
    const everyone = caseWith({
      ...s,
      definition: withRequirement("budget", {
        satisfiedBy: { all: true },
        assignment: { members: ["sam@example.org"] },
      }),
    });
    expect(
      evaluate(everyone, now, actors.kim).actions.find(
        (a) => a.command === "reassign" && a.requirementId === "budget",
      ),
    ).toBeUndefined();
    const added = caseWith({
      ...s,
      definition: withRequirement("legal", { discretionary: true }),
      changes: [change(3, { kind: "added", requirementId: "legal", reason: "Needed." })],
    });
    expect(
      evaluate(added, now, actors.kim).actions.find((a) => a.command === "close-case"),
    ).toBeUndefined();
    expect(kim).toContainEqual({ command: "add-requirement", authority: "route" });
    expect(sam.find((a) => a.command === "add-requirement")).toBeUndefined();
    expect(
      kim.find((a) => a.command === "remove-requirement" && a.requirementId === "legal"),
    ).toBeUndefined();
    expect(
      evaluate(s, now, actors.system).actions.find((a) => a.command === "decide"),
    ).toBeUndefined();
  });

  it("names a discretionary Requirement not yet added, which the Case does not show", () => {
    const s = caseWith({ definition: withRequirement("legal", { discretionary: true }) });
    expect(evaluate(s, now).requirements.map((r) => r.id)).not.toContain("legal");
    const kim = evaluate(s, now, actors.kim).actions.filter((a) => a.command === "add-requirement");
    expect(kim).toEqual([
      {
        command: "add-requirement",
        requirementId: "legal",
        name: "Legal review",
        authority: "route",
      },
      { command: "add-requirement", authority: "route" },
    ]);
  });

  it("flags a cited Policy with no version in force as a blocker and offers no decision", () => {
    const s = caseWith({
      policies: caseWith().policies.map((p) =>
        p.slug === "delegation-of-authority"
          ? { ...p, effectiveUntil: new Date("2021-01-01T00:00:00Z") }
          : p,
      ),
    });
    expect(evaluate(s, now).blockers).toContain(
      refusals.noPolicyVersion("Delegation of authority", "Approval", "decided").message,
    );
    expect(req(s, "approval")?.whyRequired).toBe(
      "Approval applies to every case, under Delegation of authority (no version in force today).",
    );
    const decided = caseWith({
      ...s,
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
      ],
    });
    expect(
      evaluate(decided, now, actors.kim).actions.find(
        (a) => a.command === "decide" && a.requirementId === "approval",
      ),
    ).toBeUndefined();
    const done = caseWith({
      ...decided,
      decisions: [...decided.decisions, decision(5, "approval", "kim")],
    });
    expect(evaluate(done, now).blockers).toEqual([]);
  });

  it("takes the version in force at an instant, the latest to take effect winning", () => {
    const at2025 = new Date("2025-01-01T00:00:00Z");
    const s = caseWith();
    const ids = (state: CaseState, when: Date) =>
      policiesInForce(state, ["procurement-policy"], when).versions.map((p) => p.versionId);
    expect(ids(s, at2025)).toEqual(["pp-v2"]);
    const v1Only = { ...s, policies: s.policies.filter((p) => p.versionId !== "pp-v2") };
    expect(policiesInForce(v1Only, ["procurement-policy"], at2025).missing).toEqual([
      "Procurement policy",
    ]);
    const v2 = s.policies.find((p) => p.versionId === "pp-v2") as CaseState["policies"][number];
    const v3 = {
      ...v2,
      versionId: "pp-v3",
      versionNumber: 3,
      effectiveFrom: new Date("2026-01-01"),
    };
    expect(ids({ ...s, policies: [...s.policies, v3] }, now)).toEqual(["pp-v3"]);
    expect(ids({ ...s, policies: [...s.policies, v3] }, at2025)).toEqual(["pp-v2"]);
    const v2b = { ...v2, versionId: "pp-v2b", versionNumber: 3 };
    expect(ids({ ...s, policies: [...s.policies, v2b] }, new Date("2025-06-01"))).toEqual([
      "pp-v2b",
    ]);
  });
});

describe("evaluation reads no check", () => {
  it("evaluates a state and its actions the same with and without checks (criterion A4)", () => {
    const decides = check("q", "Quote check", { setting: "decide", threshold: 0.9 });
    const checked = withChecks({
      forms: [{ form: "purchase-request", checks: [check("f", "Form check")] }],
      documentTypes: [
        { type: "quote", checks: [check("t", "Total check", { setting: "require" })] },
      ],
      requirements: { documents: [decides], budget: [check("b", "Budget check")] },
    });
    const quote = document(2, "documents", "doc-quote", "v1");
    const submitted = { evidence: [quote], decisions: [decision(3, "documents", "ana")] };
    const ret = decision(4, "budget", "sam", { outcome: "Return", effect: "returns" });
    const returned = change(4, {
      kind: "returned",
      requirementId: "documents",
      byRequirementId: "budget",
      decisionId: ret.id,
      by: "sam",
    });
    // Open, satisfied, returned, and ended.
    // A6 adds the comparison with and without runs, when runs exist.
    for (const base of [
      caseWith(),
      caseWith({ evidence: [quote], lastSequence: 2 }),
      caseWith({ ...submitted, lastSequence: 3 }),
      caseWith({
        ...submitted,
        decisions: [...submitted.decisions, ret],
        changes: [returned],
        lastSequence: 4,
      }),
      caseWith({ changes: [change(2, { kind: "ended", state: "closed", by: "kim" })] }),
    ]) {
      for (const actor of [actors.ana, actors.kim]) {
        expect(evaluate({ ...base, definition: checked }, now, actor, actor.id)).toEqual(
          evaluate(base, now, actor, actor.id),
        );
        expect(asks({ ...base, definition: checked }, now, actor)).toEqual(asks(base, now, actor));
      }
    }
  });
});

describe("what the case stores and keeps", () => {
  it("stores a derived status as the one it derives from", () => {
    expect(
      (["blocked", "needs_reconfirmation", "open", "satisfied", "waived"] as const).map(
        storedStatus,
      ),
    ).toEqual(["open", "satisfied", "open", "satisfied", "waived"]);
  });

  it("keeps a decision whose evidence was replaced when the process says to keep it", () => {
    const quote = document(2, "documents", "doc-quote", "v1");
    const replaced = caseWith({
      definition: { ...purchaseRequest, impact: { onEvidenceSuperseded: "keep" } },
      evidence: [quote, document(4, "documents", "doc-quote", "v2")],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    expect(status(replaced, "budget")).toBe("satisfied");
  });
});

describe("how the evaluation words asks, waits, and decisions", () => {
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
      decidesBudget({ assignment: { members: ["sam@example.com", "lee@example.com"] } }, [
        "sam",
        "lee",
      ]),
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
      // A step that asks a Role names it first, every person listed holding it (CP-3); a delegate
      // deciding for one of them is told so apart, and given no Role.
      "With the Finance role, any one of you or Lee Park can decide.",
      "With the Finance role, Sam Lee can decide.",
      "With the Finance role, each of Sam Lee and Lee Park must decide.",
      "With the Finance role, any one of Sam Lee or Lee Park can decide. Kim Chen has decided.",
      "With the Finance role, 2 of Sam Lee, Lee Park, and Ana Ruiz must decide. Kim Chen has decided.",
      "With the Finance role, any one of Person 1, Person 2, Person 3, Person 4, or 2 others can decide.",
      // One that names its people names no Role.
      "Any one of Sam Lee or Lee Park can decide.",
      "With the Finance role, Kim Chen can decide. Sam Lee has decided.",
      "With the Finance role, Sam Lee can decide. You can decide for Sam Lee.",
    ]);
    // Fewer people left than decisions needed: no rule can be met, so no line (N1).
    expect(decidesBudget({ satisfiedBy: { atLeast: 3 } }, ["sam", "lee"])).toBeUndefined();
    expectWritten(sentences, stateNames(caseWith()));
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
