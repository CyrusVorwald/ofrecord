import { UNSENT_TEXT_MAX } from "@ofrecord/schemas/limits";
import { describe, expect, it } from "vitest";
import { arrival, keptIntake, keptText, THIS_TAB, tooLong } from "./kept-intake";

describe("an intake form's kept draft", () => {
  it("keeps the values with the tab that typed them, and nothing for an empty form", () => {
    expect(keptIntake(keptText({ vendor: "Northwind" }, "t1"))).toEqual({
      tab: "t1",
      values: { vendor: "Northwind" },
      files: [],
      sources: {},
    });
    expect(keptText({})).toBe("");
    expect(keptIntake(keptText({ amount: 1 })).tab).toBe(THIS_TAB);
  });

  it("keeps the files the form holds and where a value was taken from, files alone included (wave 7)", () => {
    const file = {
      file_id: "01890000-0000-7000-8000-000000000001",
      name: "quote.pdf",
      size: 10,
      type: "quote",
      type_source: "only_type" as const,
      check_run_id: null,
      rename: null,
    };
    const sources = { amount: { check_run_id: "01890000-0000-7000-8000-000000000002" } };
    expect(keptIntake(keptText({ amount: 1 }, "t1", { files: [file], sources }))).toEqual({
      tab: "t1",
      values: { amount: 1 },
      files: [file],
      sources,
    });
    expect(keptIntake(keptText({}, "t1", { files: [file] })).files).toEqual([file]);
  });

  it("reads nothing from words that are not a draft", () => {
    for (const text of ["", "not json", "[1]", '{"vendor":"Northwind"}', '{"tab":1,"values":{}}'])
      expect(keptIntake(text)).toEqual({ tab: "", values: {}, files: [], sources: {} });
  });

  it("says a draft is too long only past what the server keeps", () => {
    expect(tooLong("x".repeat(UNSENT_TEXT_MAX))).toBe(false);
    expect(tooLong("x".repeat(UNSENT_TEXT_MAX + 1))).toBe(true);
  });
});

describe("a kept draft arriving", () => {
  const kept = {
    tab: "other",
    values: { amount: "10.00", vendor: "Northwind" },
    files: [],
    sources: {},
  };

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

  it("draws nothing over this tab's own draft being filled", () => {
    expect(arrival({ ...kept, tab: "mine" }, new Set(["amount"]), "mine")).toEqual({
      redraw: [],
      elsewhere: false,
    });
  });

  it("draws this tab's own draft into a form opened again before its read arrived", () => {
    expect(arrival({ ...kept, tab: "mine" }, new Set(), "mine")).toEqual({
      redraw: ["amount", "vendor"],
      elsewhere: false,
    });
  });
});
