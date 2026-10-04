import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  addRequirement,
  decisionsOf,
  mintId,
  moveRequirement,
  removeRequirement,
  sameDefinition,
  satisfactionOf,
  setDescription,
  setStageOf,
  stackOf,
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
      name: "Quote and justification",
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
const ids = (def: ProcessDefinition) => def.requirements.map((r) => r.id);

describe("the process draft", () => {
  it("changes nothing it was not asked to", () => {
    const touched = updateRequirement(purchase, "budget", { name: "Budget review" });
    expect(JSON.stringify(touched)).toBe(JSON.stringify(purchase));
    expect(JSON.stringify(setStageOf(purchase, "legal", "review"))).toBe(JSON.stringify(purchase));
  });

  it("mints ids from names, unique across every part, kept through a rename", () => {
    expect(mintId(purchase, "Legal review")).toBe("legal-review");
    expect(mintId(purchase, "Reviewed")).toBe("reviewed-2");
    expect(mintId(purchase, "Review")).toBe("review-2");
    expect(mintId(purchase, "  ")).toBe("requirement");
    expect(mintId(purchase, "", "milestone")).toBe("milestone");
    expect(mintId(purchase, "Ревью", "stage")).toBe("stage");
    expect(mintId(purchase, "1st review")).toBe("requirement-1st-review");
    expect(mintId(purchase, "Project review")).toBe("project-review");
    const added = addRequirement(purchase, mintId(purchase, ""), "decision");
    expect(added.stages?.[1]?.requirements).toEqual(["approval", "requirement"]);
    expect(
      updateRequirement(added, "requirement", { name: "Sign-off" }).requirements.at(-1),
    ).toEqual({
      id: "requirement",
      name: "Sign-off",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "" },
    });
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
  });

  it("moves a requirement past its neighbour in its tier, and no further", () => {
    expect(ids(moveRequirement(purchase, "legal", -1))).toEqual([
      "documents",
      "legal",
      "budget",
      "approval",
    ]);
    expect(moveRequirement(purchase, "budget", -1)).toBe(purchase);
    expect(moveRequirement(purchase, "legal", 1)).toBe(purchase);
    expect(moveRequirement(purchase, "approval", 1)).toBe(purchase);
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

  it("compares definitions whatever order their keys were written in", () => {
    const reordered = JSON.parse(JSON.stringify(purchase), (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    );
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(purchase));
    expect(sameDefinition(reordered, purchase)).toBe(true);
    expect(sameDefinition(setDescription(purchase, "Why"), purchase)).toBe(false);
    expect(sameDefinition({ requirements: [1, 2] }, { requirements: [2, 1] })).toBe(false);
  });
});
