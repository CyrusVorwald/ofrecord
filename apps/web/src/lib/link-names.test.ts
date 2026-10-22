import { describe, expect, it } from "vitest";
import { namesIn } from "./link-names";

describe("namesIn", () => {
  it("cuts a sentence at each whole name, the longest first, and keeps the rest", () => {
    expect(
      namesIn("Approval: an approval citing Delegation of authority, with Purchase request form.", [
        "Delegation",
        "Delegation of authority",
        "Purchase request form",
      ]),
    ).toEqual([
      { text: "Approval: an approval citing " },
      { text: "Delegation of authority", name: 1 },
      { text: ", with " },
      { text: "Purchase request form", name: 2 },
      { text: "." },
    ]);
  });

  it("leaves a name inside a longer word, and a sentence with no name, as they are", () => {
    expect(namesIn("Procurement policyholder", ["Procurement policy"])).toEqual([
      { text: "Procurement policyholder" },
    ]);
    expect(namesIn("Budget review", [])).toEqual([{ text: "Budget review" }]);
  });
});
