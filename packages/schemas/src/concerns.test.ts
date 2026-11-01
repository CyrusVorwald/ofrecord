import { describe, expect, it } from "vitest";
import { shownConcerns } from "./concerns.ts";

describe("the concerns a decision is made beside", () => {
  const run = (id: string, result: string | null) => ({ check_run_id: id, result });
  it("counts each run that found a concern once, on current evidence and every requirement", () => {
    expect(
      shownConcerns(
        [
          { superseded_by_evidence_id: null, checks: [run("a", "concern"), run("b", "clear")] },
          // A superseded file's concern is not the case's any more.
          { superseded_by_evidence_id: "x", checks: [run("c", "concern")] },
        ],
        { budget: [run("a", "concern"), run("d", "concern")], legal: [run("e", null)] },
      ).map((c) => c.check_run_id),
    ).toEqual(["a", "d"]);
  });
});
