import { describe, expect, it } from "vitest";
import { previewLine, undoneLine } from "./record-bulk-edit";

const names = { one: "Purchase request", many: "Purchase requests" };
type Refusal = {
  record_id: string;
  message: string;
  issues: { path: string[]; message: string }[];
};
const row = (id: string, changed: string[]) => ({ id, changed, previous: {}, values: {} }) as never;
const answer = (
  changed: number,
  holding: number,
  refused: Refusal[],
  rechecks: { any: boolean; count: number | null },
) => ({
  items: [
    ...Array.from({ length: changed }, (_, i) => row(`c${i}`, ["urgent"])),
    ...Array.from({ length: holding }, (_, i) => row(`h${i}`, [])),
  ],
  refused,
  rechecks,
});

describe("what a bulk edit says before it is sent (records-lists RL-7)", () => {
  it("names how many it changes and the open cases it re-checks, as the server counted them", () => {
    expect(previewLine(answer(5, 0, [], { any: true, count: 3 }), 5, names)).toBe(
      "Changing 5 purchase requests. It re-checks 3 open cases.",
    );
    expect(previewLine(answer(1, 0, [], { any: true, count: 1 }), 1, names)).toBe(
      "Changing 1 purchase request. It re-checks 1 open case.",
    );
    // A count the reader may not see all of is not told.
    expect(previewLine(answer(2, 0, [], { any: true, count: null }), 2, names)).toBe(
      "Changing 2 purchase requests. It re-checks the open cases that use them.",
    );
    expect(previewLine(answer(2, 0, [], { any: false, count: 0 }), 2, names)).toBe(
      "Changing 2 purchase requests. No open case uses them.",
    );
  });

  it("counts only the records the value moves, and says those that hold it already (N2)", () => {
    expect(previewLine(answer(2, 1, [], { any: false, count: 0 }), 3, names)).toBe(
      "Changing 2 purchase requests. No open case uses them. 1 already holds it.",
    );
    expect(previewLine(answer(0, 3, [], { any: false, count: 0 }), 3, names)).toBe(
      "Nothing to change. 3 already hold it.",
    );
  });

  it("says how many it leaves and why, at the first value refused", () => {
    const refused = { record_id: "r", message: "1 field needs changes.", issues: [] };
    const bad = { ...refused, issues: [{ path: ["values", "amount"], message: "Not an amount." }] };
    expect(previewLine(answer(2, 0, [bad], { any: false, count: 0 }), 3, names)).toBe(
      "Changing 2 purchase requests. No open case uses them. 1 of 3 can't change: Not an amount.",
    );
    expect(previewLine(undefined, 2, names)).toBeUndefined();
  });
});

describe("what an Undo says of the records it could not put back (review S3)", () => {
  it("names each by its record, with the server's sentence", () => {
    const left = answer(
      2,
      0,
      [
        {
          record_id: "d",
          message: "Sam Lee changed Urgent since. This would replace their change.",
          issues: [],
        },
      ],
      { any: false, count: 0 },
    );
    expect(undoneLine(left, 3, (id) => (id === "d" ? "Survey drone" : id))).toBe(
      "2 of 3 put back. Survey drone: Sam Lee changed Urgent since. This would replace their change.",
    );
    expect(undoneLine(answer(3, 0, [], { any: false, count: 0 }), 3, (id) => id)).toBeUndefined();
    const none = answer(
      0,
      0,
      [
        { record_id: "a", message: "Sam Lee changed Urgent since.", issues: [] },
        { record_id: "b", message: "Avery Admin changed Urgent since.", issues: [] },
      ],
      { any: false, count: 0 },
    );
    expect(undoneLine(none, 2, (id) => (id === "a" ? "Survey drone" : "Desk"))).toBe(
      "None of 2 put back. Survey drone: Sam Lee changed Urgent since. Desk: Avery Admin changed Urgent since.",
    );
  });
});
