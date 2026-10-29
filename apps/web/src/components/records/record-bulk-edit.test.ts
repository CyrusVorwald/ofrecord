import { describe, expect, it } from "vitest";
import { previewLine } from "./record-bulk-edit";

const names = { one: "Purchase request", many: "Purchase requests" };
const answer = (
  refused: { record_id: string; message: string; issues: { path: string[]; message: string }[] }[],
  rechecks: { any: boolean; count: number | null },
) => ({ items: [], refused, rechecks });

describe("what a bulk edit says before it is sent (records-lists RL-7)", () => {
  it("names how many it changes and the open cases it re-checks, as the server counted them", () => {
    expect(previewLine(answer([], { any: true, count: 3 }), 5, names)).toBe(
      "Changing 5 purchase requests. It re-checks 3 open cases.",
    );
    expect(previewLine(answer([], { any: true, count: 1 }), 1, names)).toBe(
      "Changing 1 purchase request. It re-checks 1 open case.",
    );
    // A count the reader may not see all of is not told.
    expect(previewLine(answer([], { any: true, count: null }), 2, names)).toBe(
      "Changing 2 purchase requests. It re-checks the open cases that use them.",
    );
    expect(previewLine(answer([], { any: false, count: 0 }), 2, names)).toBe(
      "Changing 2 purchase requests. No open case uses them.",
    );
  });

  it("says how many it leaves and why, at the first value refused", () => {
    const refused = { record_id: "r", message: "1 field needs changes.", issues: [] };
    const bad = { ...refused, issues: [{ path: ["values", "amount"], message: "Not an amount." }] };
    expect(previewLine(answer([bad], { any: false, count: 0 }), 3, names)).toBe(
      "Changing 2 purchase requests. No open case uses them. 1 of 3 can't change: Not an amount.",
    );
    expect(previewLine(answer([refused, refused], { any: false, count: 0 }), 2, names)).toBe(
      "2 of 2 can't change: 1 field needs changes.",
    );
    expect(previewLine(undefined, 2, names)).toBeUndefined();
  });
});
