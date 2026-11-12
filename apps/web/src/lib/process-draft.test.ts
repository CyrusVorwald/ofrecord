import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  addPart,
  addRequirement,
  applicabilityOf,
  conditionsHolding,
  conditionsOf,
  decisionsOf,
  impactTriggers,
  kindPatch,
  mintId,
  movedAt,
  movePart,
  moveRefusal,
  moveRequirement,
  patched,
  removeMilestone,
  removeRequirement,
  removeStage,
  renewId,
  retiredHere,
  satisfactionOf,
  setDescription,
  setImpact,
  setRequirementImpact,
  setSameTime,
  setStageOf,
  stackOf,
  stepAbove,
  stepIdOf,
  uniqueId,
  updatePart,
  updateRequirement,
} from "./process-draft";

/** The purchase request template's definition, copied: the web app may not import the engine's. */
const purchase: ProcessDefinition = {
  schemaVersion: 2,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "documents",
      name: "Quote",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { role: "Requester" },
      requires: { documents: [{ type: "quote" }, { type: "justification" }] },
    },
    {
      id: "budget",
      name: "Budget review",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
      cites: ["procurement-policy"],
      deadlineHours: 72,
    },
    {
      id: "legal",
      name: "Legal review",
      kind: "review",
      enforcement: "mandatory",
      appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Legal" },
      cites: ["procurement-policy"],
    },
    {
      id: "approval",
      name: "Approval",
      kind: "approval",
      dependsOn: ["reviewed"],
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
      distinctFrom: ["documents"],
      cites: ["delegation-of-authority"],
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents"] },
        { name: "Reject", effect: "rejects" },
      ],
    },
  ],
  stages: [
    {
      id: "review",
      name: "Review",
      requirements: ["documents", "budget", "legal"],
      completesAt: "reviewed",
    },
    {
      id: "decision",
      name: "Decision",
      requirements: ["approval"],
      entersWhen: "reviewed",
      completesAt: "approved",
    },
  ],
  milestones: [
    { id: "reviewed", name: "Reviewed", requires: ["documents", "budget", "legal"] },
    { id: "approved", name: "Approved", requires: ["approval"], final: "approved" },
  ],
  impact: { perRequirement: { documents: { onEvidenceSuperseded: "keep" } } },
};
/** A bare review named for its id, for the shapes a test builds. */
const requirement = (id: string): ProcessDefinition["requirements"][number] => ({
  id,
  name: `Name of ${id}`,
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "Finance" },
});
const ids = (def: ProcessDefinition) => def.requirements.map((r) => r.id);

describe("the process draft", () => {
  it("changes nothing it was not asked to", () => {
    const touched = updateRequirement(purchase, "budget", { name: "Budget review" });
    expect(JSON.stringify(touched)).toBe(JSON.stringify(purchase));
    expect(JSON.stringify(setStageOf(purchase, "legal", "review"))).toBe(JSON.stringify(purchase));
  });

  it("numbers an id from 2 until it is free", () => {
    expect(uniqueId("insurance-check", ["budget"])).toBe("insurance-check");
    expect(uniqueId("budget", ["budget", "budget-2", "legal"])).toBe("budget-3");
  });

  it("mints an added step's id from its name, within an authored id's 64 characters", () => {
    const name = `Review ${"the vendor's insurance certificate ".repeat(4)}`.slice(0, 120);
    const id = stepIdOf(name, []);
    expect(id).toBe("review-the-vendor-s-insurance-certificate-the-vendor-s-insur");
    expect(
      stepIdOf(
        name,
        Array.from({ length: 998 }, (_, i) => (i ? `${id}-${i + 1}` : id)),
      ),
    ).toBe(`${id}-999`);
    expect(stepIdOf("Legal check", ["legal-check"])).toBe("legal-check-2");
  });

  it("mints ids from the part's kind, unique across every part, kept through a rename", () => {
    expect(mintId(purchase, "milestone", [])).toBe("milestone");
    const staged = addPart(purchase, "stages", "stage");
    expect(mintId(staged, "stage", [])).toBe("stage-2");
    expect(
      mintId(
        { ...purchase, milestones: [{ id: "requirement", name: "", requires: [] }] },
        "requirement",
        [],
      ),
    ).toBe("requirement-2");
    const added = addRequirement(purchase, mintId(purchase, "requirement", []), "decision");
    expect(added.stages?.[1]?.requirements).toEqual(["approval", "requirement"]);
    expect(
      updateRequirement(added, "requirement", { name: "Sign-off" }).requirements.at(-1),
    ).toEqual({
      id: "requirement",
      name: "Sign-off",
      kind: "review",
      // Added at the foot of the Decision stage, it runs after the approval there (A12).
      dependsOn: ["approval"],
      satisfiedBy: { any: true },
      assignment: { role: "" },
      distinctFromSubmitter: true,
    });
    // A judgement keeps the person who submitted the case from deciding it; the others drop the rule.
    const asSubmission = updateRequirement(added, "requirement", kindPatch("submission"));
    expect(asSubmission.requirements.at(-1)?.distinctFromSubmitter).toBeUndefined();
    const asApproval = updateRequirement(asSubmission, "requirement", kindPatch("approval"));
    expect(asApproval.requirements.at(-1)?.distinctFromSubmitter).toBe(true);
    // Turned off, the field is gone, as an emptied field is.
    const off = updateRequirement(asApproval, "requirement", { distinctFromSubmitter: false });
    expect(off.requirements.at(-1)).not.toHaveProperty("distinctFromSubmitter");
  });

  it("never mints an id a saved version held, the one the draft was edited from included", () => {
    const v1 = addRequirement(addRequirement(purchase, "requirement", null), "requirement-2", null);
    const v2 = removeRequirement(v1, "requirement-2");
    expect(mintId(v2, "requirement", [])).toBe("requirement-2");
    expect(mintId(v2, "requirement", [v1, v2])).toBe("requirement-3");
    // Removed and added in one edit, the new part still takes a new id.
    expect(mintId(v2, "requirement", [v1])).toBe("requirement-3");
    expect(mintId(purchase, "milestone", [addPart(purchase, "milestones", "milestone")])).toBe(
      "milestone-2",
    );
  });

  it("finds a part whose id an earlier version gave a different part, which a new id renews", () => {
    const v1 = addRequirement(purchase, "requirement", "review");
    const v2 = removeRequirement(v1, "requirement");
    const edited = updateRequirement(v1, "requirement", { name: "Site visit" });
    // Based on v1, the part keeps its id; based on v2, which removed it, the id is retired.
    expect(retiredHere(edited, "requirements", "requirement", [v1, v2], v1)).toBe(false);
    expect(retiredHere(edited, "requirements", "requirement", [v1, v2], v2)).toBe(true);
    // Exactly as a version held it, it is restored.
    expect(retiredHere(v1, "requirements", "requirement", [v1, v2], v2)).toBe(false);
    expect(retiredHere(edited, "milestones", "requirement", [v1, v2], v2)).toBe(false);

    // A requirement's new id goes everywhere the draft names it, and back again.
    const renewed = renewId(edited, "requirements", "documents", "requirement-2");
    const approval = renewed.requirements[3];
    expect(ids(renewed)).toEqual(["requirement-2", "budget", "legal", "approval", "requirement"]);
    expect(renewed.requirements[1]?.dependsOn).toEqual(["requirement-2"]);
    expect(approval?.distinctFrom).toEqual(["requirement-2"]);
    expect(approval?.outcomes?.[1]?.returns).toEqual(["requirement-2"]);
    expect(renewed.stages?.[0]?.requirements).toEqual([
      "requirement-2",
      "budget",
      "legal",
      "requirement",
    ]);
    // The step added at the foot of Review is required by Reviewed too (review B1).
    expect(renewed.milestones[0]?.requires).toEqual([
      "requirement-2",
      "budget",
      "legal",
      "requirement",
    ]);
    expect(Object.keys(renewed.impact?.perRequirement ?? {})).toEqual(["requirement-2"]);
    expect(renewId(renewed, "requirements", "requirement-2", "documents")).toEqual(edited);
    // A milestone's, in what waits for it and each stage it starts or ends.
    const moved = renewId(purchase, "milestones", "reviewed", "milestone");
    expect(moved.milestones[0]?.id).toBe("milestone");
    expect(moved.requirements[3]?.dependsOn).toEqual(["milestone"]);
    expect(moved.stages?.map((x) => [x.entersWhen, x.completesAt])).toEqual([
      [undefined, "milestone"],
      ["milestone", "approved"],
    ]);
    expect(renewId(moved, "milestones", "milestone", "reviewed")).toEqual(purchase);
    expect(renewId(purchase, "stages", "review", "stage").stages?.map((x) => x.id)).toContain(
      "stage",
    );
  });

  it("removes a requirement from every place that names it, deleting what that empties", () => {
    const removed = removeRequirement(purchase, "documents");
    expect(ids(removed)).toEqual(["budget", "legal", "approval"]);
    const [budget, legal, approval] = removed.requirements;
    expect(budget).not.toHaveProperty("dependsOn");
    expect(legal).not.toHaveProperty("dependsOn");
    expect(approval).not.toHaveProperty("distinctFrom");
    expect(approval?.outcomes?.[1]).toEqual({ name: "Return", effect: "returns" });
    expect(removed.stages?.[0]?.requirements).toEqual(["budget", "legal"]);
    expect(removed.milestones[0]?.requires).toEqual(["budget", "legal"]);
    expect(removed).not.toHaveProperty("impact");
    // Emptied, a required list stays, so the schema still reads it.
    const bare = removeRequirement(removeRequirement(purchase, "approval"), "documents");
    expect(bare.milestones[1]?.requires).toEqual([]);
    expect(bare.stages?.[1]?.requirements).toEqual([]);
  });

  it("deletes an optional field an edit empties, and keeps a required one", () => {
    const edited = updateRequirement(purchase, "budget", {
      cites: [],
      deadlineHours: undefined,
      description: "",
      requires: { documents: [] },
      name: "",
    });
    expect(edited.requirements[1]).toEqual({
      id: "budget",
      name: "",
      kind: "review",
      dependsOn: ["documents"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    });
    expect(setDescription(setDescription(purchase, "Why"), "")).toEqual(purchase);
    // A check's margin or a score's bound emptied is no key at all, so the draft is as saved.
    type Margin = { op: string; within?: number | undefined };
    const compare: Margin = { op: "=" };
    const kept = new Set<string>();
    expect(patched(patched(compare, { within: 2 }, kept), { within: undefined }, kept)).toEqual(
      compare,
    );
    const score: { max: number; min?: number | undefined } = { max: 10 };
    expect(patched<typeof score>({ ...score, min: 0 }, { min: undefined }, kept)).toEqual(score);
    expect(patched(score, { min: 0 }, kept)).toEqual({ ...score, min: 0 });
  });

  it("moves a step past its neighbour in its tier, which keeps when it runs", () => {
    expect(ids(moveRequirement(purchase, "legal", -1))).toEqual([
      "documents",
      "legal",
      "budget",
      "approval",
    ]);
    expect(moveRequirement(purchase, "legal", 1)).toBe(purchase);
    expect(moveRequirement(purchase, "approval", 1)).toBe(purchase);
  });

  it("moves a step past the one it waits for, which swaps the order they run in (A12)", () => {
    const dependsOn = (def: ProcessDefinition, id: string) =>
      def.requirements.find((r) => r.id === id)?.dependsOn;
    // Budget review above the quote: it runs first, and the quote waits for it.
    const up = moveRequirement(purchase, "budget", -1);
    expect(dependsOn(up, "budget")).toBeUndefined();
    expect(dependsOn(up, "documents")).toEqual(["budget"]);
    expect(dependsOn(up, "legal")).toEqual(["documents"]);
    // The quote has two steps after it, so moving it down is no single swap.
    expect(moveRequirement(purchase, "documents", 1)).toBe(purchase);
    // In a chain, down past the one after it, and whatever waited for that one waits for it.
    const chain = setSameTime(purchase, "legal", false);
    expect(dependsOn(chain, "legal")).toEqual(["budget"]);
    const down = moveRequirement(chain, "budget", 1);
    expect(dependsOn(down, "legal")).toEqual(["documents"]);
    expect(dependsOn(down, "budget")).toEqual(["legal"]);
  });

  it("says the step above and runs a step at the same time as it, or after it (A12)", () => {
    expect(stepAbove(purchase, "legal")).toEqual({ id: "budget", sameTime: true });
    expect(stepAbove(purchase, "budget")).toEqual({ id: "documents", sameTime: false });
    expect(stepAbove(purchase, "documents")).toBeUndefined();
    const after = setSameTime(purchase, "legal", false);
    expect(stepAbove(after, "legal")).toEqual({ id: "budget", sameTime: false });
    const again = setSameTime(after, "legal", true);
    expect(again.requirements.find((r) => r.id === "legal")?.dependsOn).toEqual(["documents"]);
  });

  it("puts a requirement in one stage at most, in definition order", () => {
    const moved = setStageOf(purchase, "documents", "decision");
    expect(moved.stages?.map((s) => s.requirements)).toEqual([
      ["budget", "legal"],
      ["documents", "approval"],
    ]);
    const twice = {
      ...purchase,
      stages: purchase.stages?.map((s) => ({ ...s, requirements: ids(purchase) })),
    };
    expect(
      setStageOf(twice, "budget", null).stages?.map((s) => s.requirements.includes("budget")),
    ).toEqual([false, false]);
  });

  it("stacks the requirements by stage and by what each waits for", () => {
    expect(stackOf(purchase).map((g) => [g.stage?.id ?? null, g.tiers])).toEqual([
      ["review", [["documents"], ["budget", "legal"]]],
      ["decision", [["approval"]]],
    ]);
    const loose = setStageOf(purchase, "documents", null);
    expect(stackOf(loose).map((g) => [g.stage?.id ?? null, g.tiers])).toEqual([
      [null, [["documents"]]],
      ["review", [["budget", "legal"]]],
      ["decision", [["approval"]]],
    ]);
    const { stages: _none, ...unstaged } = purchase;
    expect(stackOf(unstaged).map((g) => [g.stage, g.tiers])).toEqual([
      [null, [["documents"], ["budget", "legal"], ["approval"]]],
    ]);
  });

  it("stacks a requirement after what it waits for, whatever order they were written in", () => {
    const r = (id: string, dependsOn: string[] = []) => ({
      id,
      name: id,
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: "Legal" },
      dependsOn,
    });
    const tiers = (requirements: ReturnType<typeof r>[], milestones = purchase.milestones) =>
      stackOf({ ...purchase, stages: [], requirements, milestones })[0]?.tiers;
    expect(tiers([r("a", ["b", "c"]), r("b"), r("c", ["b"])])).toEqual([["b"], ["c"], ["a"]]);
    // A cycle, here through a milestone, stops where it closes.
    expect(
      tiers([r("a", ["m"]), r("b", ["a"])], [{ id: "m", name: "M", requires: ["b"] }]),
    ).toEqual([["b"], ["a"]]);
  });

  it("maps decisions needed to how a requirement is satisfied", () => {
    expect(satisfactionOf("1")).toEqual({ any: true });
    expect(satisfactionOf("3")).toEqual({ atLeast: 3 });
    expect(satisfactionOf("all")).toEqual({ all: true });
    const r = purchase.requirements[0] as ProcessDefinition["requirements"][number];
    expect(decisionsOf(r)).toBe("1");
    expect(decisionsOf({ ...r, satisfiedBy: { atLeast: 1 } })).toBe("1");
    expect(decisionsOf({ ...r, satisfiedBy: { atLeast: 4 } })).toBe("4");
  });

  it("marks mandatory by enforcement, and standard by leaving it out", () => {
    const standard = updateRequirement(purchase, "legal", { enforcement: undefined });
    expect(standard.requirements[2]).not.toHaveProperty("enforcement");
    const mandatory = updateRequirement(standard, "legal", { enforcement: "mandatory" });
    expect(mandatory.requirements[2]?.enforcement).toBe("mandatory");
  });

  it("adds an empty stage and milestone for their fields to fill, and edits each in place", () => {
    const added = addPart(addPart(purchase, "stages", "stage"), "milestones", "milestone");
    expect(added.stages?.at(-1)).toEqual({
      id: "stage",
      name: "",
      requirements: [],
      completesAt: "",
    });
    expect(added.milestones.at(-1)).toEqual({ id: "milestone", name: "", requires: [] });
    const { stages: _none, ...unstaged } = purchase;
    expect(addPart(unstaged, "stages", "stage").stages).toHaveLength(1);
    const edited = updatePart(
      updatePart(added, "stages", "decision", { entersWhen: "", name: "Decide" }),
      "milestones",
      "approved",
      { final: undefined, requires: [] },
    );
    expect(edited.stages?.[1]).toEqual({
      id: "decision",
      name: "Decide",
      requirements: ["approval"],
      completesAt: "approved",
    });
    expect(edited.milestones[1]).toEqual({ id: "approved", name: "Approved", requires: [] });
    // A Completes at emptied stays, for the schema's "Choose a milestone." to mark.
    expect(updatePart(added, "stages", "stage", { completesAt: "" }).stages?.at(-1)).toHaveProperty(
      "completesAt",
      "",
    );
  });

  it("removes a milestone from what waits for it or enters at it, and empties what completes at it", () => {
    const removed = removeMilestone(purchase, "reviewed");
    expect(removed.milestones.map((m) => m.id)).toEqual(["approved"]);
    expect(removed.requirements[3]).not.toHaveProperty("dependsOn");
    expect(removed.stages?.[1]).not.toHaveProperty("entersWhen");
    expect(removed.stages?.[0]?.completesAt).toBe("");
  });

  it("keeps every part no id in it maps elsewhere", () => {
    for (const moved of [
      removeMilestone(purchase, "approved"),
      renewId(purchase, "milestones", "approved", "done"),
    ]) {
      expect(moved.requirements[1]).toBe(purchase.requirements[1]);
      expect(moved.requirements[2]).toBe(purchase.requirements[2]);
      expect(moved.requirements[3]).toBe(purchase.requirements[3]);
      expect(moved.stages?.[0]).toBe(purchase.stages?.[0]);
      expect(moved.stages?.[1]).not.toBe(purchase.stages?.[1]);
      expect(moved.stages?.[1]?.completesAt).not.toBe("approved");
    }
  });

  it("removing a milestone moves an Outcome condition that blocks it to closing the case", () => {
    const held = updateRequirement(purchase, "approval", {
      outcomes: [
        {
          name: "Approve with a condition",
          effect: "satisfies_with_condition",
          condition: {
            text: "Sentinel hint",
            owner: { role: "Approver" },
            verifier: { role: "Approver" },
            blocks: { milestone: "reviewed" },
          },
        },
      ],
    });
    expect(conditionsHolding(held, "reviewed")).toBe(1);
    const removed = removeMilestone(held, "reviewed");
    expect(removed.requirements[3]?.outcomes?.[0]?.condition?.blocks).toEqual({ closure: true });
    expect(conditionsHolding(removed, "reviewed")).toBe(0);
    // A rename still follows the condition.
    const renamed = renewId(held, "milestones", "reviewed", "milestone");
    expect(renamed.requirements[3]?.outcomes?.[0]?.condition?.blocks).toEqual({
      milestone: "milestone",
    });
  });

  it("removes a stage alone, and the stages with the last", () => {
    const one = removeStage(purchase, "review");
    expect(one.stages?.map((s) => s.id)).toEqual(["decision"]);
    expect(one.requirements).toBe(purchase.requirements);
    expect(removeStage(one, "decision")).not.toHaveProperty("stages");
  });

  it("moves a stage or a milestone past its neighbour, and no further", () => {
    expect(movePart(purchase, "stages", "decision", -1).stages?.map((s) => s.id)).toEqual([
      "decision",
      "review",
    ]);
    expect(movePart(purchase, "stages", "review", -1)).toBe(purchase);
    expect(movePart(purchase, "milestones", "reviewed", 1).milestones.map((m) => m.id)).toEqual([
      "approved",
      "reviewed",
    ]);
    expect(movePart(purchase, "milestones", "approved", 1)).toBe(purchase);
  });

  it("reads an applicability as conditions, and writes conditions back as it was", () => {
    const legal = purchase.requirements[2] as ProcessDefinition["requirements"][number];
    const conditions = conditionsOf(legal);
    expect(conditions).toEqual([{ attribute: "amount", op: ">=", value: 25000 }]);
    expect(applicabilityOf(conditions ?? [])).toEqual(legal.appliesWhen);
    expect(applicabilityOf([{ attribute: "urgent", op: "is", value: false }])).toEqual({
      all: [{ attribute: "urgent", is: [false] }],
    });
    expect(applicabilityOf([])).toBeUndefined();
    expect(conditionsOf({ ...legal, appliesWhen: undefined })).toEqual([]);
    const other = (is: unknown) =>
      conditionsOf({ ...legal, appliesWhen: { all: [{ attribute: "category", is }] } } as never);
    expect(other(["services", "software"])).toBeNull();
    expect(other({ not: ["services"] })).toBeNull();
    expect(other("-")).toBeNull();
    expect(other([{ date: "2026-05-01" }])).toBeNull();
    expect(other([{ op: "<", value: { date: "2026-05-01" } }])).toBeNull();
    expect(other([{ from: 1, to: 2 }])).toBeNull();
    expect(other([null])).toEqual([{ attribute: "category", op: "is", value: null }]);
    expect(
      conditionsOf({ ...legal, appliesWhen: { any: [legal.appliesWhen] } } as never),
    ).toBeNull();
    const cleared = updateRequirement(purchase, "legal", { appliesWhen: undefined });
    expect(cleared.requirements[2]).not.toHaveProperty("appliesWhen");
    // A condition still being filled is sent as it stands, for the check to mark.
    const filling = applicabilityOf([{ attribute: "", op: "is", value: "" }]);
    expect(
      updateRequirement(purchase, "legal", { appliesWhen: filling }).requirements[2]?.appliesWhen,
    ).toEqual({
      all: [{ attribute: "", is: [""] }],
    });
  });
});

describe("the settings every requirement now edits (AUT-X2)", () => {
  const def = {
    schemaVersion: 2,
    name: "P",
    intake: "f",
    requirements: [
      {
        id: "a",
        name: "A",
        kind: "submission",
        satisfiedBy: { any: true },
        assignment: { role: "R" },
      },
      {
        id: "b",
        name: "B",
        kind: "approval",
        dependsOn: ["a"],
        satisfiedBy: { any: true },
        assignment: { role: "R" },
      },
    ],
    milestones: [],
  } satisfies ProcessDefinition;

  it("keep the process's impact policy only where it keeps a decision, beside each requirement's own", () => {
    const kept = setImpact(def, { onFactChange: "keep", onDependencyReopen: "reconfirm" });
    expect(kept.impact).toEqual({ onFactChange: "keep" });
    const own = setRequirementImpact(kept, "b", { onEvidenceSuperseded: "keep" });
    expect(own.impact).toEqual({
      onFactChange: "keep",
      perRequirement: { b: { onEvidenceSuperseded: "keep" } },
    });
    expect(setRequirementImpact(own, "b", {}).impact).toEqual({ onFactChange: "keep" });
    expect(setImpact(def, { onFactChange: "reconfirm" }).impact).toBeUndefined();
    expect(impactTriggers(own.impact)).toEqual({
      onEvidenceSuperseded: "reconfirm",
      onFactChange: "keep",
      onDependencyReopen: "reconfirm",
    });
  });

  it("move an outcome one place, and leave the list as it is at either end", () => {
    const list = ["Approve", "Return", "Reject"];
    expect(movedAt(list, 1, -1)).toEqual(["Return", "Approve", "Reject"]);
    expect(movedAt(list, 2, 1)).toBe(list);
    expect(movedAt(list, 0, -1)).toBe(list);
  });

  it("keep a requirement's hand-off turned off, which its default would turn on", () => {
    const off = updateRequirement(def, "a", { reassignableByAssignee: false });
    expect(off.requirements[0]?.reassignableByAssignee).toBe(false);
  });
  it("add a step after the last of its stage, beside each other there, and first in an empty one", () => {
    const after = addRequirement(purchase, "check", "review");
    expect(after.requirements.at(-1)?.dependsOn).toEqual(["budget", "legal"]);
    expect(stepAbove(after, "check")).toEqual({ id: "legal", sameTime: false });
    const alone = addRequirement({ ...purchase, stages: [] }, "first", null);
    expect(alone.requirements.at(-1)?.dependsOn).toEqual(["approval"]);
    const empty = addRequirement({ ...purchase, requirements: [], stages: [] }, "first", null);
    expect(empty.requirements[0]).not.toHaveProperty("dependsOn");
  });

  it("make what ends a step's stage, and the case, require a step added after its last (review B1)", () => {
    const requires = (def: ProcessDefinition, id: string) =>
      def.milestones.find((m) => m.id === id)?.requires;
    const decided = addRequirement(purchase, "manager", "decision");
    expect(decided.requirements.at(-1)?.dependsOn).toEqual(["approval"]);
    expect(requires(decided, "approved")).toEqual(["approval", "manager"]);
    const reviewed = addRequirement(purchase, "check", "review");
    expect(requires(reviewed, "reviewed")).toEqual(["documents", "budget", "legal", "check"]);
    expect(requires(reviewed, "approved")).toEqual(["approval"]);
  });

  it("turn at the same time off again to exactly what the step waited for (review S1)", () => {
    const def: ProcessDefinition = {
      ...purchase,
      stages: [],
      milestones: [],
      requirements: [
        { ...requirement("a"), dependsOn: undefined },
        { ...requirement("b"), dependsOn: ["a"] },
        { ...requirement("c"), dependsOn: ["a"] },
        { ...requirement("z"), dependsOn: ["b", "c"] },
      ].map(({ dependsOn, ...r }) => (dependsOn ? { ...r, dependsOn } : r)),
    };
    expect(stepAbove(def, "z")).toEqual({ id: "c", sameTime: false });
    const on = setSameTime(def, "z", true);
    expect(on.requirements.at(-1)?.dependsOn).toEqual(["b", "a"]);
    const off = setSameTime(on, "z", false);
    expect(off.requirements.at(-1)?.dependsOn).toEqual(["b", "c"]);
  });

  it("refuse a move that would wait in a circle across stages, and keep what milestones imply (review S2)", () => {
    const def: ProcessDefinition = {
      ...purchase,
      requirements: [
        requirement("first"),
        { ...requirement("later"), dependsOn: ["first", "y"] },
        { ...requirement("y"), dependsOn: ["first"] },
      ],
      stages: [
        { id: "s", name: "S", requirements: ["first", "later"], completesAt: "done" },
        { id: "t", name: "T", requirements: ["y"], completesAt: "done" },
      ],
      milestones: [{ id: "done", name: "Done", requires: ["later"], final: "approved" }],
    };
    expect(moveRequirement(def, "later", -1)).toBe(def);
    expect(moveRefusal(def, "later", -1)).toBe(
      "Name of later cannot move up: it would then wait, through steps in other stages, for itself.",
    );
    expect(moveRefusal(def, "first", 1)).toBe(
      "Name of first cannot move down: it would then wait, through steps in other stages, for itself.",
    );
    expect(moveRefusal(purchase, "budget", -1)).toBeUndefined();
    // Two steps, the approval moved above the quote: the end still requires the quote.
    const pair: ProcessDefinition = {
      ...purchase,
      stages: [],
      requirements: [requirement("quote"), { ...requirement("approval"), dependsOn: ["quote"] }],
      milestones: [{ id: "approved", name: "Approved", requires: ["approval"], final: "approved" }],
    };
    const up = moveRequirement(pair, "approval", -1);
    expect(up.requirements.find((r) => r.id === "quote")?.dependsOn).toEqual(["approval"]);
    expect(up.milestones[0]?.requires).toEqual(["approval", "quote"]);
  });
});
