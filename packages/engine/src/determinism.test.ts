import { describe, expect, it } from "vitest";
import { run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { withRequirement } from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decision,
  document,
  reassignment,
} from "./fixtures/state.ts";

function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe("determinism", () => {
  const quote = document(2, "documents", "doc-quote", "v1");
  const state = caseWith({
    evidence: [
      quote,
      document(6, "documents", "doc-quote", "v2"),
      document(7, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
    ],
    decisions: [
      decision(3, "documents", "ana"),
      decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
      decision(5, "legal", "lee"),
    ],
    changes: [change(8, { kind: "reopened", requirementId: "legal", reason: "Recheck." })],
    factChanges: [{ attribute: "vendor", sequence: 9, at: at(9) }],
    // The later reassignment decides whom Approval asks.
    reassignments: [reassignment(10, "approval", ["kim"]), reassignment(11, "approval", ["ana"])],
    lastSequence: 11,
  });

  // What one entry records together shares its sequence: two items, two fact changes, two Returns.
  const ret = decision(7, "approval", "kim", { outcome: "Return", effect: "returns" });
  const ties = caseWith({
    definition: withRequirement(
      "approval",
      {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["documents", "budget"] },
        ],
      },
      withRequirement("legal", {
        appliesWhen: {
          all: [
            { attribute: "amount", is: [{ op: ">=", value: 25000 }] },
            { attribute: "vendor", is: "-" },
          ],
        },
      }),
    ),
    facts: { amount: 30000, vendor: "Acme" },
    evidence: [
      document(2, "documents", "doc-quote", "v1", { documentCurrentVersionId: "v9" }),
      document(2, "documents", "doc-just", "v1", {
        documentTypeSlug: "justification",
        documentCurrentVersionId: "v9",
      }),
    ],
    decisions: [
      decision(3, "documents", "ana"),
      decision(4, "budget", "sam"),
      decision(5, "legal", "lee"),
      ret,
    ],
    factChanges: [
      { attribute: "vendor", sequence: 6, at: at(6) },
      { attribute: "amount", sequence: 6, at: at(6) },
    ],
    changes: [
      change(7, {
        kind: "returned",
        requirementId: "documents",
        byRequirementId: "approval",
        decisionId: ret.id,
      }),
      change(7, {
        kind: "returned",
        requirementId: "budget",
        byRequirementId: "approval",
        decisionId: ret.id,
      }),
    ],
    lastSequence: 7,
  });

  it("does not depend on the order of input arrays", () => {
    const decide = {
      command: "decide",
      requirementId: "legal",
      decisionId: "d-x",
      outcome: "Approve",
    } as const;
    const baseRun = run(state, decide, actors.lee, at(21));
    if (!baseRun.ok) throw new Error("decide was refused");
    for (const s of [state, ties]) {
      const base = evaluate(s, at(20), actors.kim);
      for (const seed of [1, 2, 3]) {
        const mixed = {
          ...s,
          evidence: shuffled(s.evidence, seed),
          decisions: shuffled(s.decisions, seed + 10),
          changes: shuffled(s.changes, seed + 20),
          factChanges: shuffled(s.factChanges, seed + 30),
          policies: shuffled(s.policies, seed + 40),
          reassignments: shuffled(s.reassignments, seed + 50),
        };
        expect(evaluate(mixed, at(20), actors.kim)).toEqual(base);
        if (s !== state) continue;
        const mixedRun = run(mixed, decide, actors.lee, at(21));
        if (!mixedRun.ok) throw new Error("decide was refused");
        expect(mixedRun.after).toEqual(baseRun.after);
      }
    }
  });
});
