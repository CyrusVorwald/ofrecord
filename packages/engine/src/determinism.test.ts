import { describe, expect, it } from "vitest";
import { run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { actors, at, caseWith, change, decision, document } from "./fixtures/state.ts";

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
    lastSequence: 9,
  });

  it("evaluates the same state to the same result", () => {
    expect(evaluate(state, at(20), actors.kim)).toEqual(evaluate(state, at(20), actors.kim));
  });

  it("does not depend on the order of input arrays", () => {
    const base = evaluate(state, at(20), actors.kim);
    for (const seed of [1, 2, 3]) {
      const mixed = {
        ...state,
        evidence: shuffled(state.evidence, seed),
        decisions: shuffled(state.decisions, seed + 10),
        changes: shuffled(state.changes, seed + 20),
      };
      expect(evaluate(mixed, at(20), actors.kim)).toEqual(base);
      const r1 = run(
        state,
        { command: "decide", requirementId: "legal", decisionId: "d-x", outcome: "Approve" },
        actors.lee,
        at(21),
      );
      const r2 = run(
        mixed,
        { command: "decide", requirementId: "legal", decisionId: "d-x", outcome: "Approve" },
        actors.lee,
        at(21),
      );
      expect(r1.ok && r2.ok && r1.after).toEqual(r2.ok && r2.after);
    }
  });
});
