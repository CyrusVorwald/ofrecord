import { describe, expect, it } from "vitest";
import type { TurnRun } from "./reads.ts";
import type { Source } from "./sources.ts";
import { draftReason } from "./tasks.ts";

/** "Draft my reason" (ADR 0013): what it asks the model, beside the person's words. */
describe("draft my reason", () => {
  it("names a requirement whose name holds 'on case' whole when drafting my reason", async () => {
    const label = "Review on case files, Case 12";
    const source = { key: "requirement:c1/review@3", label } as Source;
    const run = { sources: new Map([[source.key, source]]) } as unknown as TurnRun;
    const asked = await draftReason({ projectId: "p1", caseId: "c1" }, "review", "Approve").ask(
      run,
      "Keep it short.",
    );
    expect(asked.text).toContain(`on ${label}.`);
  });
});
