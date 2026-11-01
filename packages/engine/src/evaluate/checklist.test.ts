import { describe, expect, it } from "vitest";
import { bothDocuments, withRequirement } from "../fixtures/purchase-request.ts";
import { actors, at, caseWith, change, decision, document } from "../fixtures/state.ts";
import { expectWritten, sampleNames } from "../fixtures/writing.ts";
import { evaluate, withSummary } from "./index.ts";

/** A case of the purchase request as it asked before wave 7, for the quote and a justification. */
const caseWithBoth = (patch: Parameters<typeof caseWith>[0] = {}) =>
  caseWith({ definition: bothDocuments, ...patch });

// The conditions of a decision, as GitHub's merge box lists them above Merge (docs/case-model.md,
// Evaluation): one line per condition the requirement has, each with the engine's sentence.

const now = at(50);
const reviewed = [
  decision(2, "documents", "ana"),
  decision(3, "budget", "sam"),
  decision(4, "legal", "lee"),
];
const checklist = (state: ReturnType<typeof caseWith>, id: string, reader?: string) =>
  evaluate(
    state,
    now,
    reader ? actors[reader as keyof typeof actors] : undefined,
    reader,
  ).requirements.find((r) => r.id === id)?.checklist;

describe("checklistOf", () => {
  it("lists to the approver what it waited for, separation of duties, and the deadline, all met", () => {
    expect(checklist(caseWith({ decisions: reviewed }), "approval", "kim")).toEqual([
      { kind: "dependencies", met: true, sentence: "The Reviewed milestone is reached." },
      {
        kind: "separation",
        met: true,
        sentence: "You did not submit this case or decide Quote.",
      },
      { kind: "deadline", met: true, sentence: "It is due on 11 May 2026." },
    ]);
  });

  it("states the rule to someone who may not decide, and the refusal to someone it bars", () => {
    const state = caseWith({ decisions: reviewed });
    expect(checklist(state, "approval")?.find((l) => l.kind === "separation")).toEqual({
      kind: "separation",
      met: true,
      sentence: "Approval is decided by someone who did not submit this case or decide Quote.",
    });
    expect(checklist(state, "approval", "ana")?.find((l) => l.kind === "separation")).toEqual({
      kind: "separation",
      met: false,
      sentence: "You cannot decide Approval because you decided Quote.",
    });
  });

  it("names what a blocked requirement waits for, and what evidence is missing", () => {
    const state = caseWithBoth();
    expect(checklist(state, "approval")?.[0]).toEqual({
      kind: "dependencies",
      met: false,
      sentence: "Approval waits for the Reviewed milestone.",
    });
    expect(checklist(state, "documents")?.filter((l) => l.kind === "evidence")).toEqual([
      { kind: "evidence", met: false, sentence: "The quote is missing." },
      { kind: "evidence", met: false, sentence: "The justification is missing." },
    ]);
    const added = caseWithBoth({
      evidence: [
        document(1, "documents", "doc-quote", "v1"),
        document(1, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
    });
    expect(checklist(added, "documents")?.filter((l) => l.kind === "evidence")).toEqual([
      {
        kind: "evidence",
        met: true,
        sentence: "Everything it asks for is added: quote and justification.",
      },
    ]);
  });

  it("says a requirement it waited for is satisfied, or was waived", () => {
    const dependency = (state: ReturnType<typeof caseWith>) =>
      checklist(state, "budget")?.find((l) => l.kind === "dependencies");
    expect(dependency(caseWith({ decisions: [decision(2, "documents", "ana")] }))).toEqual({
      kind: "dependencies",
      met: true,
      sentence: "Quote is satisfied.",
    });
    const waived = change(2, { kind: "waived", requirementId: "documents", reason: "Covered." });
    expect(dependency(caseWith({ changes: [waived] }))).toEqual({
      kind: "dependencies",
      met: true,
      sentence: "Quote was waived.",
    });
  });

  it("marks a deadline that passed as not met", () => {
    const late = caseWith({ decisions: reviewed });
    const lines = evaluate(late, at(5000), actors.kim, "kim").requirements.find(
      (r) => r.id === "approval",
    )?.checklist;
    expect(lines?.find((l) => l.kind === "deadline")?.met).toBe(false);
  });

  it("says who else must decide when more than one decision is needed", () => {
    const state = caseWith({
      definition: withRequirement("approval", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...caseWith().eligibility, approval: ["kim", "sam"] },
      decisions: reviewed,
    });
    expect(checklist(state, "approval", "kim")?.find((l) => l.kind === "others")).toEqual({
      kind: "others",
      met: false,
      sentence: "After yours, 1 more approval is needed. Sam Lee is asked.",
    });
    expect(checklist(state, "approval")?.find((l) => l.kind === "others")).toEqual({
      kind: "others",
      met: false,
      sentence: "2 more approvals are needed. Kim Chen and Sam Lee are asked.",
    });
    const one = { ...state, decisions: [...reviewed, decision(5, "approval", "sam")] };
    expect(checklist(one, "approval", "kim")?.find((l) => l.kind === "others")).toEqual({
      kind: "others",
      met: true,
      sentence: "Your decision completes Approval.",
    });
    // An Actor the case names nowhere is "someone", as every other sentence says.
    const named = { ...state, names: { ...state.names, actors: { kim: "Kim Chen" } } };
    expect(checklist(named, "approval")?.find((l) => l.kind === "others")?.sentence).toBe(
      "2 more approvals are needed. Kim Chen and someone are asked.",
    );
  });

  it("is empty once the requirement is no longer to be worked", () => {
    expect(checklist(caseWith({ decisions: reviewed }), "budget")).toEqual([]);
  });
});

describe("how a decision's conditions are headed", () => {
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
    // The Checks' line counts each Check in the way, as its list says them: never "1 thing" above
    // three concerns (clarity critique, decider).
    const checks = { kind: "checks" as const, met: false, sentence: "Sentinel.", things: 3 };
    expect(withSummary([checks, line(false)]).checklistSummary).toBe(
      "4 things to look at before you decide.",
    );
    expectWritten(summaries as string[], sampleNames);
  });
});
