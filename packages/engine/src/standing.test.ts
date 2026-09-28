import { describe, expect, it } from "vitest";
import { withRequirement } from "./fixtures/purchase-request.ts";
import { at, caseWith, decision, document, reassignment } from "./fixtures/state.ts";
import { assignments, decisionEvidenceIds, evaluate, evidenceStanding } from "./index.ts";

const now = at(50);

describe("evidenceStanding", () => {
  it("names each item's standing: current, stale for a newer version or a change at its source, or superseded", () => {
    const current = document(2, "documents", "quote", "q1");
    const newer = document(3, "documents", "memo", "m1", { documentCurrentVersionId: "m2" });
    const changed = document(4, undefined, "budget", "b1", { sourceChanged: true });
    const replaced = document(5, "documents", "plan", "p1", { documentCurrentVersionId: "p2" });
    const replacement = document(6, "documents", "plan", "p2", { documentCurrentVersionId: "p2" });
    const state = caseWith({ evidence: [replacement, changed, current, newer, replaced] });
    const standing = evidenceStanding(state);
    const of = (id: string) => {
      const found = standing.get(id);
      return found && { stale: found.stale, supersededBy: found.supersededBy };
    };
    expect(of(current.id)).toEqual({ stale: null, supersededBy: null });
    expect(of(newer.id)).toEqual({ stale: "newer_version", supersededBy: null });
    expect(of(changed.id)).toEqual({ stale: "source_changed", supersededBy: null });
    expect(of(replaced.id)).toEqual({ stale: "newer_version", supersededBy: replacement.id });
    expect(of(replacement.id)).toEqual({ stale: null, supersededBy: null });
    expect(standing.size).toBe(5);
  });

  it("says in a sentence that an item was replaced", () => {
    const replaced = document(2, "documents", "plan", "p1");
    const replacement = document(3, "documents", "plan", "p2");
    const standing = evidenceStanding(caseWith({ evidence: [replaced, replacement] }));
    expect(standing.get(replaced.id)?.supersededSentence).toBe(
      "The quote was replaced by a newer version.",
    );
    expect(standing.get(replacement.id)?.supersededSentence).toBeNull();
  });

  it("cites every current item on the case, those toward no requirement first, then by requirement", () => {
    const legal = document(2, "legal", "memo", "m1");
    const unbound = document(3, undefined, "note", "n1");
    const replaced = document(4, "documents", "plan", "p1");
    const budget = document(5, "budget", "sheet", "s1");
    const replacement = document(6, "documents", "plan", "p2");
    const state = caseWith({ evidence: [budget, replacement, legal, unbound, replaced] });
    expect(decisionEvidenceIds(state)).toEqual([unbound.id, replacement.id, budget.id, legal.id]);
  });

  it("says why an item is stale, naming the Requirement it was bound toward if any", () => {
    const unbound = document(2, undefined, "quote", "q1", { documentCurrentVersionId: "q2" });
    const moved = document(3, undefined, "quote-2", "r1", { sourceChanged: true });
    const bound = document(4, "documents", "quote-3", "s1", { sourceChanged: true });
    const fresh = document(5, undefined, "quote-4", "t1");
    const standing = evidenceStanding(caseWith({ evidence: [unbound, moved, bound, fresh] }));
    expect(standing.get(unbound.id)?.staleSentence).toBe("The quote changed after it was added.");
    expect(standing.get(moved.id)?.staleSentence).toBe(
      "The quote changed at its source after it was added.",
    );
    expect(standing.get(bound.id)?.staleSentence).toBe(
      "The quote changed at its source after it was added to Quote and justification.",
    );
    expect(standing.get(fresh.id)?.staleSentence).toBeNull();
  });

  it("words a bound item's sentence as the evaluation does", () => {
    const stale = document(2, "documents", "quote", "q1", { documentCurrentVersionId: "q2" });
    const state = caseWith({ evidence: [stale] });
    const documents = evaluate(state, now).requirements.find((r) => r.id === "documents");
    expect(documents?.evidence.stale).toEqual([
      evidenceStanding(state).get(stale.id)?.staleSentence,
    ]);
  });

  it("agrees with the evaluation's sentences about the same items", () => {
    const stale = document(2, "documents", "quote", "q1", { documentCurrentVersionId: "q2" });
    const state = caseWith({ evidence: [stale] });
    const documents = evaluate(state, now).requirements.find((r) => r.id === "documents");
    expect(documents?.evidence.stale).toHaveLength(1);
    expect(evidenceStanding(state).get(stale.id)?.stale).toBe("newer_version");
  });
});

describe("assignments", () => {
  it("names the Role a pool Assignment waits on", () => {
    expect(assignments(caseWith(), now)).toEqual([
      { requirementId: "documents", assigneeActorId: null, assigneeRole: "Requester" },
    ]);
  });

  it("names no Role once someone is named, and names it again when the Requirement returns to its policy", () => {
    const named = caseWith({ reassignments: [reassignment(2, "documents", ["ana"])] });
    expect(assignments(named, now)).toEqual([
      { requirementId: "documents", assigneeActorId: "ana" },
    ]);
    const returned = caseWith({
      reassignments: [reassignment(2, "documents", ["ana"]), reassignment(3, "documents", null)],
    });
    expect(assignments(returned, now)).toEqual([
      { requirementId: "documents", assigneeActorId: null, assigneeRole: "Requester" },
    ]);
  });

  it("names who a pool does not ask: those separation of duties bars", () => {
    const state = caseWith({
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam"),
        decision(4, "legal", "lee"),
      ],
    });
    const approval = assignments(state, now).find((a) => a.requirementId === "approval");
    expect(approval).toEqual({
      requirementId: "approval",
      assigneeActorId: null,
      assigneeRole: "Approver",
      barredActorIds: ["ana"],
    });
    const before = caseWith({ decisions: [decision(2, "documents", "ana")] });
    expect(
      assignments(before, now).find((a) => a.requirementId === "budget")?.barredActorIds,
    ).toBeUndefined();
  });

  it("names no Role under a members policy", () => {
    const state = caseWith({
      definition: withRequirement("documents", { assignment: { members: ["ana@example.com"] } }),
    });
    expect(assignments(state, now)).toEqual([
      { requirementId: "documents", assigneeActorId: "ana" },
    ]);
  });
});
