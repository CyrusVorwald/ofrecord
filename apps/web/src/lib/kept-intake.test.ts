import { UNSENT_TEXT_MAX } from "@ofrecord/schemas/limits";
import { describe, expect, it } from "vitest";
import { arrival, keptIntake, keptText, THIS_TAB, tooLong } from "./kept-intake";

describe("an intake form's kept draft", () => {
  it("keeps the values with the tab that typed them, and nothing for an empty form", () => {
    expect(keptIntake(keptText({ vendor: "Northwind" }, "t1"))).toEqual({
      tab: "t1",
      values: { vendor: "Northwind" },
    });
    expect(keptText({})).toBe("");
    expect(keptIntake(keptText({ amount: 1 })).tab).toBe(THIS_TAB);
  });

  it("reads nothing from words that are not a draft", () => {
    for (const text of ["", "not json", "[1]", '{"vendor":"Northwind"}', '{"tab":1,"values":{}}'])
      expect(keptIntake(text)).toEqual({ tab: "", values: {} });
  });

  it("says a draft is too long only past what the server keeps", () => {
    expect(tooLong("x".repeat(UNSENT_TEXT_MAX))).toBe(false);
    expect(tooLong("x".repeat(UNSENT_TEXT_MAX + 1))).toBe(true);
  });
});

describe("a kept draft arriving", () => {
  const kept = { tab: "other", values: { amount: "10.00", vendor: "Northwind" } };

  it("draws every field of a form not yet touched", () => {
    expect(arrival(kept, new Set(), "mine")).toEqual({
      redraw: ["amount", "vendor"],
      elsewhere: false,
    });
  });

  it("draws nothing over a form being filled here, and says another tab typed it", () => {
    expect(arrival(kept, new Set(["amount"]), "mine")).toEqual({ redraw: [], elsewhere: true });
  });

  it("draws only the untouched fields from a draft no tab names", () => {
    expect(arrival({ tab: "", values: kept.values }, new Set(["amount"]), "mine")).toEqual({
      redraw: ["vendor"],
      elsewhere: false,
    });
  });

  it("draws nothing for this tab's own draft", () => {
    expect(arrival({ ...kept, tab: "mine" }, new Set(), "mine")).toEqual({
      redraw: [],
      elsewhere: false,
    });
  });
});
