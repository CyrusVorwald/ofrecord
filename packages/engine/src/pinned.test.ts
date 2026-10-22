import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { tightened } from "./commands/lifecycle.ts";
import { type CommandInput, run } from "./commands/run.ts";
import { normalizeRequirement } from "./definition.ts";
import { evaluate } from "./evaluate/index.ts";
import { added, participants, partyCase } from "./fixtures/participants.ts";
import { purchaseRequest, withRequirement } from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decision,
  document,
  okAt,
  reassignment,
} from "./fixtures/state.ts";
import { addFileRefusal } from "./index.ts";
import type { Actor, CaseState } from "./state.ts";

/** Behaviours a mutation of the engine once changed with no test failing (Stryker). */

const now = at(10);
const ok = okAt(now);
const quote = document(2, "documents", "doc-quote", "v1", { documentTypeSlug: "quote" });
const justification = document(3, "documents", "doc-just", "v1", {
  documentTypeSlug: "justification",
});
const submitted = (patch: Partial<CaseState> = {}) =>
  caseWith({
    evidence: [quote, justification],
    decisions: [decision(4, "documents", "ana", { outcome: "Submit" })],
    lastSequence: 4,
    ...patch,
  });
const requirement = (e: ReturnType<typeof evaluate>, id: string) =>
  e.requirements.find((r) => r.id === id);

describe("what a mutation once passed unseen", () => {
  it("refuses, and does not offer, evidence from a Member who may not write", () => {
    const readOnly = {
      ...actors.ana,
      permissions: ["project.read", "project.assignments.complete"],
    } satisfies Actor;
    const r = run(
      caseWith(),
      {
        command: "add-evidence",
        evidenceId: "e-x",
        kind: "document",
        requirementId: "documents",
        documentId: "doc-x",
        documentVersionId: "vx",
        documentCurrentVersionId: "vx",
        documentTypeSlug: "quote",
      },
      readOnly,
      now,
    );
    expect(r.ok ? null : r.refusal.code).toBe("not-permitted");
    expect(
      evaluate(caseWith(), now, readOnly).actions.filter((a) => a.command === "add-evidence"),
    ).toEqual([]);
  });

  it("refuses a decision whose shown evidence differs from the current set, even at the same size", () => {
    const newer = document(5, "documents", "doc-quote", "v2");
    const state = submitted({ evidence: [quote, justification, newer], lastSequence: 5 });
    const decide = (shownEvidenceIds: string[]): CommandInput => ({
      command: "decide",
      requirementId: "budget",
      decisionId: `d-${shownEvidenceIds.length}-${shownEvidenceIds[0]}`,
      outcome: "Approve",
      shownEvidenceIds,
    });
    // The current set is the newer quote and the justification; the replaced quote is not in it.
    expect(ok(state, decide([newer.id, justification.id]), actors.sam).decision).toBeDefined();
    for (const shown of [[quote.id, justification.id], [newer.id]]) {
      const r = run(state, decide(shown), actors.sam, now);
      expect(r.ok ? null : r.refusal.code).toBe("evidence-replaced");
    }
  });

  it("accepts a participant's shown set, which leaves out evidence toward other requirements", () => {
    const mine = added("e-fin", "q2-reports", "financial-report", "dana", 1);
    const perf = added("e-perf", "q2-reports", "performance-report", "dana", 2);
    const theirs = added("e-memo", "q2-review", "financial-report", "rowan", 3);
    const state = partyCase({ evidence: [mine, perf, theirs], lastSequence: 3 });
    const r = ok(
      state,
      {
        command: "decide",
        requirementId: "q2-reports",
        decisionId: "d-dana",
        outcome: "Submit",
        shownEvidenceIds: [mine.id, perf.id],
      },
      participants.dana,
    );
    expect(r.decision?.deciderId).toBe("dana");
  });

  it("ends a reassignment at its Requirement's reopening or removal, and at nothing else", () => {
    const base = submitted({
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
      reassignments: [reassignment(5, "budget", ["lee"])],
      lastSequence: 5,
    });
    const asked = (s: CaseState) => requirement(evaluate(s, now), "budget")?.waitingOn;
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

  it("waits for a dependency it returned only as the Return", () => {
    const returning = withRequirement("budget", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents"] },
      ],
    });
    const r = ok(
      submitted({ definition: returning }),
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-ret",
        outcome: "Return",
        rationale: "The quote is old.",
      },
      actors.sam,
    );
    expect(requirement(r.after, "budget")?.blockedBy).toEqual(["documents"]);
  });

  it("records no Return to a target that does not apply", () => {
    const returning = withRequirement("approval", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents", "legal"] },
      ],
    });
    // At 10,000 Legal review does not apply, so Approval waits only for the budget review.
    const state = submitted({
      definition: returning,
      facts: { amount: 10000 },
      decisions: [
        decision(4, "documents", "ana", { outcome: "Submit" }),
        decision(5, "budget", "sam"),
      ],
      lastSequence: 5,
    });
    const r = ok(
      state,
      {
        command: "decide",
        requirementId: "approval",
        decisionId: "d-app",
        outcome: "Return",
        rationale: "Missing a page.",
      },
      actors.kim,
    );
    expect(
      r.entry.detail.changes.flatMap((c) => (c.kind === "returned" ? [c.requirementId] : [])),
    ).toEqual(["documents"]);
  });

  it("names the Attribute a cleared fact leaves no row for, and only a cleared one", () => {
    const set = (value: Extract<CommandInput, { command: "set-fact" }>["value"]) =>
      ok(caseWith(), { command: "set-fact", attribute: "amount", value }, actors.kim).entry.detail
        .changed_attributes;
    expect(set(null)).toEqual(["amount"]);
    expect(set([])).toEqual(["amount"]);
    expect(set(["x"])).toBeUndefined();
    expect(set(20000)).toBeUndefined();
  });

  it("counts a re-evaluation as a change when it only affects a Decision", () => {
    const state = submitted({
      decisions: [
        decision(4, "documents", "ana", { outcome: "Submit" }),
        decision(5, "legal", "lee"),
      ],
      lastSequence: 5,
    });
    // Legal review still applies at 40,000, has no deadline, and reads Amount.
    const r = ok(
      state,
      { command: "reevaluate", facts: { amount: 40000 }, changedAttributes: ["amount"] },
      actors.system,
    );
    expect(r.changed).toBe(true);
    expect(requirement(r.after, "legal")?.status).toBe("needs_reconfirmation");
  });

  it("records a closed case's end once", () => {
    const r = ok(caseWith(), { command: "close-case", reason: "Withdrawn." }, actors.kim);
    expect(r.entry.detail.changes.filter((c) => c.kind === "ended")).toHaveLength(1);
  });

  it("tightens a Requirement that asks for a new Form beside the ones it had", () => {
    const prior = {
      ...(purchaseRequest.requirements[0] as Requirement),
      requires: { forms: ["a"] },
    };
    const next = { ...prior, requires: { forms: ["a", "b"] } };
    expect(
      tightened(
        normalizeRequirement(prior, purchaseRequest),
        normalizeRequirement(next, purchaseRequest),
      ),
    ).toBe(true);
  });

  it("re-adds a Requirement a migration removed, never one a command removed", () => {
    const withoutLegal = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.filter((r) => r.id !== "legal"),
      milestones: purchaseRequest.milestones.map((m) => ({
        ...m,
        requires: m.requires.filter((id) => id !== "legal"),
      })),
      stages: purchaseRequest.stages?.map((s) => ({
        ...s,
        requirements: s.requirements.filter((id) => id !== "legal"),
      })),
    };
    const migrate = (s: CaseState, definition = purchaseRequest) =>
      ok(s, { command: "migrate-case", definition }, actors.kim);
    const dropped = migrate(caseWith(), withoutLegal);
    // A version that only removes still changes the case.
    expect(dropped.changed).toBe(true);
    expect(migrate(dropped.state).entry.detail.migration?.added).toEqual(["legal"]);
    const removed = ok(
      submitted(),
      { command: "remove-requirement", requirementId: "budget", reason: "Not needed." },
      actors.kim,
    );
    expect(migrate(removed.state).entry.detail.migration?.notReAdded).toEqual(["budget"]);
  });

  it("changes the case by a version that only tightens a Requirement", () => {
    const r = ok(
      caseWith(),
      {
        command: "migrate-case",
        definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      },
      actors.kim,
    );
    expect(r.entry.detail.migration?.migrated).toEqual(["budget"]);
    expect(r.changed).toBe(true);
  });

  it("names no Party for a reassigned Requirement, or for one whose Party has no name", () => {
    const why = (s: CaseState) =>
      requirement(evaluate(s, now, participants.dana, "dana"), "q2-reports")?.whyYouMayAct;
    const reassigned = partyCase({
      eligibility: { "q2-reports": ["dana", "rowan"], "q2-review": ["rowan"] },
      reassignments: [reassignment(1, "q2-reports", ["rowan"])],
    });
    expect(why(reassigned)).toBe("You were asked to act on this requirement.");
    expect(why(partyCase({ facts: { party: "unknown" } }))).toBe(
      "You were asked to act on this requirement.",
    );
    const { parties: _p, ...unnamed } = partyCase().names;
    expect(why(partyCase({ names: unnamed }))).toBe("You were asked to act on this requirement.");
    // With no one invited, a Party with no name is not said.
    const nobody = partyCase({
      facts: { party: "unknown" },
      eligibility: { "q2-reports": [], "q2-review": ["rowan"] },
    });
    expect(requirement(evaluate(nobody, now), "q2-reports")?.explanation).toContain(
      "No one is currently able to act on this.",
    );
  });

  it("says who added a Requirement by command, and when", () => {
    const optional = {
      ...(purchaseRequest.requirements[1] as Requirement),
      id: "optional",
      name: "Second budget review",
      discretionary: true,
    };
    const r = ok(
      caseWith({
        definition: {
          ...purchaseRequest,
          requirements: [...purchaseRequest.requirements, optional],
        },
      }),
      { command: "add-requirement", requirementId: "optional", reason: "Large order" },
      actors.kim,
    );
    expect(requirement(r.after, "optional")?.whyRequired).toBe(
      `Second budget review was added by Kim Chen on ${"1 May 2026"}: Large order.`,
    );
  });

  it("holds an External Participant to every command's permission but add-evidence's", () => {
    const r = run(
      partyCase(),
      { command: "set-fact", attribute: "party", value: "marrow" },
      participants.dana,
      now,
    );
    expect(r.ok ? null : r.refusal.code).toBe("not-permitted");
  });

  it("refuses a shown set that names more than the current evidence", () => {
    const state = submitted();
    const r = run(
      state,
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-more",
        outcome: "Approve",
        shownEvidenceIds: [quote.id, justification.id, "e-gone"],
      },
      actors.sam,
      now,
    );
    expect(r.ok ? null : r.refusal.code).toBe("evidence-replaced");
  });

  it("supersedes nothing by a decision that does not return", () => {
    const two = submitted({
      definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
    });
    const r = ok(
      two,
      { command: "decide", requirementId: "budget", decisionId: "d-lee", outcome: "Approve" },
      actors.lee,
    );
    expect(r.supersededDecisionIds).toEqual([]);
  });

  it("refuses a file from a Member who may not write, even one asked on the requirement", () => {
    const readOnly = {
      ...actors.ana,
      permissions: ["project.read", "project.assignments.complete"],
    } satisfies Actor;
    expect(addFileRefusal(caseWith(), "documents", readOnly, now)?.code).toBe("not-permitted");
  });

  it("records the authority a fact change, a re-evaluation, and a migration rest on", () => {
    const set = ok(caseWith(), { command: "set-fact", attribute: "amount", value: 10 }, actors.kim);
    const recheck = ok(
      caseWith(),
      { command: "reevaluate", facts: { amount: 10 }, changedAttributes: ["amount"] },
      actors.system,
    );
    const migrated = ok(
      caseWith(),
      {
        command: "migrate-case",
        definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      },
      actors.kim,
    );
    expect([set, recheck, migrated].map((r) => r.entry.authority)).toEqual([
      "project.write",
      "system",
      "route",
    ]);
  });
});
