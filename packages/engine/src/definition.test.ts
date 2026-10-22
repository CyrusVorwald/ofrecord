import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  ancestors,
  findCycle,
  type Node,
  normalizeRequirement,
  offeredOutcomes,
} from "./definition.ts";
import { purchaseRequest } from "./fixtures/purchase-request.ts";

const requirement = (patch: Partial<Requirement>): Requirement => ({
  id: "x",
  name: "Extra check",
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "Finance" },
  ...patch,
});
const normalized = (patch: Partial<Requirement>, definition: ProcessDefinition = purchaseRequest) =>
  normalizeRequirement(requirement(patch), definition);

describe("normalizeRequirement", () => {
  it("gives each kind its default outcomes, with Return only when there is something to return to", () => {
    const outcomes = (patch: Partial<Requirement>) =>
      normalized(patch).outcomes.map((o) => [o.name, o.returns]);
    expect(outcomes({ kind: "submission" })).toEqual([["Submit", []]]);
    expect(outcomes({ kind: "acknowledgement", dependsOn: ["budget"] })).toEqual([
      ["Acknowledge", []],
    ]);
    expect(outcomes({ kind: "approval", dependsOn: ["documents", "reviewed"] })).toEqual([
      ["Approve", []],
      ["Return", ["documents", "budget", "legal"]],
    ]);
  });

  it("reads a dependency as a requirement unless it names only a milestone", () => {
    const { stages: _stages, ...unstaged } = purchaseRequest;
    const shared: ProcessDefinition = {
      ...unstaged,
      milestones: [...purchaseRequest.milestones, { id: "budget", name: "Budget", requires: [] }],
    };
    const r = normalized({ dependsOn: ["budget", "reviewed", "ghost"] }, shared);
    expect([r.requirementDependencies, r.milestoneDependencies]).toEqual([
      ["budget", "ghost"],
      ["reviewed"],
    ]);
    expect(r.stageId).toBeUndefined();
  });

  it("lets a submission or acknowledgement be reassigned by whoever is asked, and a requirement's own impact rule win", () => {
    expect(
      (["submission", "acknowledgement", "review", "approval"] as const).map(
        (kind) => normalized({ kind }).reassignableByAssignee,
      ),
    ).toEqual([true, true, false, false]);
    const impact: ProcessDefinition = {
      ...purchaseRequest,
      impact: {
        onEvidenceSuperseded: "keep",
        onDependencyReopen: "keep",
        perRequirement: {
          x: { onEvidenceSuperseded: "reconfirm", onDependencyReopen: "reconfirm" },
        },
      },
    };
    expect(normalized({}, impact).impact).toEqual({
      onEvidenceSuperseded: "reconfirm",
      onFactChange: "reconfirm",
      onDependencyReopen: "reconfirm",
    });
  });
});

describe("the dependency graph", () => {
  const edges = (entries: [string, string[]][]) =>
    new Map(entries.map(([k, v]) => [k as Node, v as Node[]]));

  it("finds the cycle from the smallest node, along the smallest edge, with only its own nodes", () => {
    expect(
      findCycle(
        edges([
          ["r:c", ["r:d"]],
          ["r:d", ["r:c"]],
          ["r:a", ["r:x", "r:b"]],
          ["r:x", []],
          ["r:b", ["r:a"]],
        ]),
      ),
    ).toEqual(["r:a", "r:b"]);
    expect(
      findCycle(
        edges([
          ["r:a", ["r:c", "r:b"]],
          ["r:b", ["r:a"]],
          ["r:c", ["r:a"]],
        ]),
      ),
    ).toEqual(["r:a", "r:b"]);
  });

  it("reaches every node along the edges, and nothing from a node with none", () => {
    const graph = edges([["r:a", ["r:z"]]]);
    expect(ancestors(graph, "r:a" as Node)).toEqual(new Set(["r:z"]));
    expect(ancestors(graph, "r:ghost" as Node)).toEqual(new Set());
  });
});

describe("offeredOutcomes", () => {
  it("names each requirement's outcomes as the engine offers them, by id, for an editor to show (AUT-X2)", () => {
    const offered = offeredOutcomes(purchaseRequest);
    expect(Object.keys(offered)).toEqual(purchaseRequest.requirements.map((r) => r.id));
    for (const r of purchaseRequest.requirements)
      expect(offered[r.id]).toEqual(
        normalizeRequirement(r, purchaseRequest).outcomes.map((o) => ({
          name: o.name,
          effect: o.effect,
          returns: o.returns,
        })),
      );
  });
});
