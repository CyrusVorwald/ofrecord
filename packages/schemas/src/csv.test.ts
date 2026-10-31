import { describe, expect, it } from "vitest";
import { joinValues } from "./csv.ts";
import { splitValues } from "./csv-split.ts";

describe("several values in one cell (eow-c review)", () => {
  it("writes plain values bare, and quotes one holding the mark, a quote, or edge space", () => {
    expect(joinValues(["Roads", "Parks"])).toBe("Roads;Parks");
    expect(joinValues(["Smith; Jones", 'The "Annex"', " padded"])).toBe(
      '"Smith; Jones";"The ""Annex""";" padded"',
    );
  });

  it("reads back every value as it was written, and a person's typing trimmed", () => {
    for (const values of [
      ["Roads", "Parks"],
      ["Smith; Jones", 'The "Annex"', " padded", "plain"],
      ["one"],
    ])
      expect(splitValues(joinValues(values))).toEqual(values);
    expect(splitValues(" Roads ;  Parks;; ")).toEqual(["Roads", "Parks"]);
    expect(splitValues("")).toEqual([]);
  });
});
