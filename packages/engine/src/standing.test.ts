import { describe, expect, it } from "vitest";
import { withRequirement } from "./fixtures/purchase-request.ts";
import { at, caseWith, decision, document, reassignment } from "./fixtures/state.ts";
import { decisionEvidenceIds, desiredAssignments, evaluate, evidenceStanding } from "./index.ts";
import type { EvidenceItem } from "./state.ts";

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
    // Replaced by a bound newer version, it is superseded, not stale (docs/documents.md).
    expect(of(replaced.id)).toEqual({ stale: null, supersededBy: replacement.id });
    expect(standing.get(replaced.id)?.staleSentence).toBeNull();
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

  it("supersedes an item only by a later one for the same document or form, requirement, and role", () => {
    const form = (sequence: number, formId?: string): EvidenceItem => ({
      id: `fr-${sequence}-${formId ?? "none"}`,
      sequence,
      at: at(sequence),
      kind: "form_response",
      requirementId: "documents",
      ...(formId ? { formId, formResponseId: `fr-${sequence}` } : {}),
    });
    const unnamed = (sequence: number): EvidenceItem => {
      const { documentId: _id, ...item } = document(sequence, "documents", "", "v1");
      return item;
    };
    const supersededBy = (...evidence: EvidenceItem[]) => {
      const standing = evidenceStanding(caseWith({ evidence }));
      return evidence.map((e) => standing.get(e.id)?.supersededBy ?? null);
    };
    const quote = document(2, "documents", "plan", "p1");
    expect(supersededBy(quote, document(3, "budget", "plan", "p2"))).toEqual([null, null]);
    expect(supersededBy(quote, document(3, "documents", "plan", "p2", { role: "Signed" }))).toEqual(
      [null, null],
    );
    expect(supersededBy(quote, document(3, "documents", "other", "o1"))).toEqual([null, null]);
    expect(supersededBy(unnamed(2), unnamed(3))).toEqual([null, null]);
    // A later form response for the same form replaces the earlier one; a document never does.
    const response = form(4, "purchase-request");
    const resubmitted = form(5, "purchase-request");
    expect(supersededBy(response, resubmitted)).toEqual([resubmitted.id, null]);
    expect(supersededBy(response, form(5, "other-form"))).toEqual([null, null]);
    expect(supersededBy(form(4), form(5))).toEqual([null, null]);
    const sameForm = document(4, "documents", "plan", "p1", { formId: "purchase-request" });
    expect(supersededBy(sameForm, resubmitted)).toEqual([null, null]);
    expect(
      evidenceStanding(caseWith({ evidence: [response, resubmitted] })).get(response.id)
        ?.supersededSentence,
    ).toBe("The form response was replaced by a newer version.");
    // A document whose type has no name is called a document.
    const { documentTypeSlug: _type, ...untyped } = document(2, "documents", "plan", "p1");
    const standing = evidenceStanding(
      caseWith({ evidence: [untyped, document(3, "documents", "plan", "p2")] }),
    );
    expect(standing.get(untyped.id)?.supersededSentence).toBe(
      "The document was replaced by a newer version.",
    );
  });

  it("cites every current item on the case, those toward no requirement first, then by requirement", () => {
    const legal = document(2, "legal", "memo", "m1");
    const unbound = document(3, undefined, "note", "n1");
    const replaced = document(4, "documents", "plan", "p1");
    const budget = document(5, "budget", "sheet", "s1");
    const replacement = document(6, "documents", "plan", "p2");
    const unbound2 = document(7, undefined, "note-2", "n2");
    const budget2 = document(8, "budget", "sheet-2", "s2");
    const state = caseWith({
      evidence: [budget2, budget, replacement, legal, unbound2, unbound, replaced],
    });
    expect(decisionEvidenceIds(state)).toEqual([
      unbound.id,
      unbound2.id,
      replacement.id,
      budget.id,
      budget2.id,
      legal.id,
    ]);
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
      "The quote changed at its source after it was added to Quote.",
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
});

describe("assignments", () => {
  it("names the Role a pool Assignment waits on", () => {
    expect(desiredAssignments(caseWith(), now)).toEqual([
      { requirementId: "documents", assigneeActorId: null, assigneeRole: "Requester" },
    ]);
  });

  it("names no Role once someone is named, and names it again when the Requirement returns to its policy", () => {
    const named = caseWith({ reassignments: [reassignment(2, "documents", ["ana"])] });
    expect(desiredAssignments(named, now)).toEqual([
      { requirementId: "documents", assigneeActorId: "ana" },
    ]);
    const returned = caseWith({
      reassignments: [reassignment(2, "documents", ["ana"]), reassignment(3, "documents", null)],
    });
    expect(desiredAssignments(returned, now)).toEqual([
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
    const approval = desiredAssignments(state, now).find((a) => a.requirementId === "approval");
    expect(approval).toEqual({
      requirementId: "approval",
      assigneeActorId: null,
      assigneeRole: "Approver",
      barredActorIds: ["ana"],
      dueAt: new Date("2026-05-12T00:00:00.000Z"),
    });
    const before = caseWith({ decisions: [decision(2, "documents", "ana")] });
    expect(
      desiredAssignments(before, now).find((a) => a.requirementId === "budget")?.barredActorIds,
    ).toBeUndefined();
  });

  it("follows the latest reassignment, leaves out whoever decided, keeps the deadline, and asks nothing of a requirement not added", () => {
    const eligibility = {
      ...caseWith().eligibility,
      documents: ["ana", "kim", "sam"],
      budget: ["sam", "lee"],
    };
    const latest = caseWith({
      eligibility,
      reassignments: [reassignment(3, "documents", ["kim"]), reassignment(2, "documents", ["sam"])],
    });
    expect(desiredAssignments(latest, now)).toEqual([
      { requirementId: "documents", assigneeActorId: "kim" },
    ]);
    const submitted = [decision(2, "documents", "ana")];
    const three = withRequirement("budget", { satisfiedBy: { atLeast: 3 } });
    const pool = caseWith({
      definition: three,
      decisions: [...submitted, decision(3, "budget", "sam"), decision(4, "budget", "lee")],
    });
    expect(desiredAssignments(pool, now).find((a) => a.requirementId === "budget")).toEqual({
      requirementId: "budget",
      assigneeActorId: null,
      assigneeRole: "Finance",
      barredActorIds: ["lee", "sam"],
      dueAt: at(73),
    });
    const named = caseWith({
      definition: three,
      eligibility,
      decisions: [...submitted, decision(3, "budget", "sam")],
      reassignments: [reassignment(2, "budget", ["sam", "lee"])],
    });
    expect(desiredAssignments(named, now).filter((a) => a.requirementId === "budget")).toEqual([
      { requirementId: "budget", assigneeActorId: "lee", dueAt: at(73) },
    ]);
    const unadded = caseWith({
      definition: withRequirement("legal", { discretionary: true }),
      decisions: submitted,
    });
    expect(desiredAssignments(unadded, now).map((a) => a.requirementId)).toEqual(["budget"]);
  });

  it("names no Role under a members policy", () => {
    const state = caseWith({
      definition: withRequirement("documents", { assignment: { members: ["ana@example.com"] } }),
    });
    expect(desiredAssignments(state, now)).toEqual([
      { requirementId: "documents", assigneeActorId: "ana" },
    ]);
  });
});
