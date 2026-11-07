import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { requirement, storyCase } from "../testing/stories";
import {
  type BulkRow,
  commonOutcomes,
  concernsOf,
  decidedSentence,
  decisionsOf,
  judge,
  needsReason,
  readiness,
} from "./bulk-decide";

const row = (fields: Partial<BulkRow> = {}): BulkRow => ({
  id: "row-12",
  projectId: "p",
  caseId: "c",
  caseNumber: 12,
  title: "Laptops",
  requirementId: "budget",
  requirementName: "Budget review",
  onBehalfOf: null,
  fact: undefined,
  ...fields,
});
const nameOf = () => "Sam Lee";
type Outcomes = RequirementEvaluation["outcomes"];
const approveReturnReject: Outcomes = [
  { name: "Approve", effect: "satisfies", rationaleRequired: false },
  { name: "Return", effect: "returns", rationaleRequired: true },
  { name: "Reject", effect: "rejects", rationaleRequired: true },
];

/** The story case with its budget review offering `outcomes`, the reader's own unless `onBehalfOf`. */
function caseWith(outcomes: Outcomes = approveReturnReject, onBehalfOf?: string): CaseDetail {
  const names = outcomes.map((o) => o.name);
  return storyCase({
    evaluation: {
      requirements: [requirement({ id: "budget", name: "Budget review", outcomes })],
      actions: [
        {
          command: "decide",
          requirementId: "budget",
          outcomes: names,
          ...(onBehalfOf ? { onBehalfOf } : {}),
        },
      ],
    },
  });
}

describe("which rows the bulk decide panel takes", () => {
  it("takes the reader's own decision with its Outcomes", () => {
    const judged = judge(row(), caseWith(), nameOf);
    expect(judged).toMatchObject({ ok: true });
    expect(judged?.ok && judged.outcomes.map((o) => o.name)).toEqual([
      "Approve",
      "Return",
      "Reject",
    ]);
  });

  it("waits for the case to be read", () => {
    expect(judge(row(), undefined, nameOf)).toBeUndefined();
  });

  it("leaves out a delegator's row and one that may be vetoed, each with why", () => {
    expect(judge(row({ onBehalfOf: "sam" }), caseWith(), nameOf)).toEqual({
      ok: false,
      reason: "Case 12 is for Sam Lee. Decide for them one case at a time.",
    });
    expect(judge(row(), caseWith(approveReturnReject, "sam"), nameOf)).toMatchObject({
      ok: false,
      reason: "Case 12 is for Sam Lee. Decide for them one case at a time.",
    });
    const veto: Outcomes = [
      ...approveReturnReject,
      { name: "Veto", effect: "vetoes" as const, rationaleRequired: true },
    ];
    expect(judge(row(), caseWith(veto), nameOf)).toEqual({
      ok: false,
      reason: "Case 12 may be vetoed. Decide on it on its own.",
    });
  });

  it("leaves out a case that waits on the reader for several decisions, or no longer waits", () => {
    expect(judge(row({ requirementId: undefined }), undefined, nameOf)).toMatchObject({
      ok: false,
    });
    const decided = storyCase({ evaluation: { actions: [] } });
    expect(judge(row(), decided, nameOf)).toEqual({
      ok: false,
      reason: "Case 12 does not wait on you.",
    });
  });

  it("offers only the Outcomes every row shares, never one that sets a condition", () => {
    const conditional: Outcomes = [
      ...approveReturnReject,
      {
        name: "Approve with conditions",
        effect: "satisfies_with_condition" as const,
        rationaleRequired: false,
        conditionHint: "Name it.",
      },
    ];
    const first = judge(row(), caseWith(conditional), nameOf);
    const second = judge(row(), caseWith(approveReturnReject.slice(0, 2)), nameOf);
    if (!(first && second)) throw new Error("Both cases were read.");
    expect(commonOutcomes([first, second]).map((o) => o.name)).toEqual(["Approve", "Return"]);
    const other = judge(
      row(),
      caseWith([{ name: "Accept", effect: "satisfies", rationaleRequired: false }]),
      nameOf,
    );
    if (!other) throw new Error("The case was read.");
    expect(commonOutcomes([first, other])).toEqual([]);
    expect(needsReason([first, second], "Return")).toBe(true);
    expect(needsReason([first, second], "Approve")).toBe(false);
  });
});

describe("what the panel says once every decision has answered", () => {
  it("counts the decisions done and those that need a look", () => {
    const done = { state: "done" as const, result: {} as never };
    const refused = { state: "refused" as const, message: "", changes: [], conflict: true };
    expect(decidedSentence("Approve", [done, done, done, done, done, done, refused])).toBe(
      "Chose Approve on 6. 1 needs a look.",
    );
    // The Outcome's name as its author gave it, never put in the past: no "Denyed".
    expect(decidedSentence("Deny", [done])).toBe("Chose Deny on 1.");
    expect(decidedSentence("Return", [refused, refused])).toBe("2 need a look.");
  });
});

describe("which rows have concerns", () => {
  const check = (id: string, result: "concern" | "clear" | null) => ({
    check_run_id: `run-${id}-${result}`,
    check_id: id,
    check_name: id,
    result,
    requester_sentence: null,
    reviewer_sentences: [],
    track_record: null,
    taken: null,
  });
  const withChecks = (fields: Partial<CaseDetail>): CaseDetail => ({ ...caseWith(), ...fields });

  it("names the runs that found a concern, as the emailed page counts them: current files and every step", () => {
    const file = caseWith().evidence[0];
    if (!file) throw new Error("The story case has a file.");
    const detail = withChecks({
      evidence: [
        { ...file, checks: [check("vendor", "concern"), check("signed", "clear")] },
        // A superseded file's concern is not the case's any more.
        {
          ...file,
          id: "old",
          superseded_by_evidence_id: file.id,
          checks: [check("old", "concern")],
        },
      ],
      requirement_checks: {
        budget: [check("vendor", "concern"), check("amount", "concern"), check("hidden", null)],
        other: [check("elsewhere", "concern")],
      },
    });
    const runs = ["run-vendor-concern", "run-amount-concern", "run-elsewhere-concern"];
    expect(concernsOf(detail)).toEqual(runs);
    expect(judge(row(), detail, nameOf)).toMatchObject({ ok: true, concerns: runs });
  });

  it("keeps rows with concerns apart from the ready ones", () => {
    const rows = [{ concerns: [] }, { concerns: ["a", "b"] }, { concerns: [] }];
    expect(readiness(rows)).toEqual({
      ready: [{ concerns: [] }, { concerns: [] }],
      flagged: [{ concerns: ["a", "b"] }],
    });
  });
});

describe("the decisions a bulk decide sends", () => {
  it("sends one for each row whose case is read, and marks a row with no read refused, never dropped", () => {
    const read = row({ id: "row-1", caseId: "c1" });
    const unread = row({ id: "row-2", caseId: "c2" });
    const detail = storyCase();
    const { items, unsent } = decisionsOf(
      [read, unread],
      (r) => (r === read ? detail : undefined),
      () => ({ outcome: "Approve" }) as never,
    );
    expect(items).toEqual([
      {
        id: "row-1",
        projectId: "p",
        caseId: "c1",
        body: { outcome: "Approve" },
        version: detail.case.version,
      },
    ]);
    expect([...unsent]).toEqual([
      [
        "row-2",
        {
          state: "refused",
          message: "Not sent: its case could not be read. Open it to decide.",
          changes: [],
          conflict: false,
        },
      ],
    ]);
    expect(decidedSentence("Approve", [...unsent.values()])).toBe("1 needs a look.");
  });
});
