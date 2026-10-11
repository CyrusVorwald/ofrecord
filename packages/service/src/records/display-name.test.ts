import { describe, expect, it } from "vitest";
import { recordDisplayName } from "./display-name.ts";

describe("a record's display name", () => {
  it("is its first text value on one line, so a line break cannot forge a line where it is shown", () => {
    const values = [{ attribute_id: "a", value: "  Northwind\r\nTraders\t Ltd " }];
    expect(recordDisplayName(values, 12)).toBe("Northwind Traders Ltd");
  });

  it("is the case's own label when the record holds no text", () => {
    expect(recordDisplayName([{ attribute_id: "a", value: " \n " }], 12)).toBe("Case 12");
  });

  it("is the value of the attribute created first that holds text", () => {
    const later = { attribute_id: "b", value: "Later" };
    expect(recordDisplayName([later, { attribute_id: "a", value: "Earlier" }], 12)).toBe("Earlier");
    expect(
      recordDisplayName(
        [
          { attribute_id: "b", value: "Next" },
          { attribute_id: "a", value: "  " },
        ],
        12,
      ),
    ).toBe("Next");
  });

  it("reads a reference as the name of the record it names, and a name that is a reference as the case's label", () => {
    const values = [
      { attribute_id: "b", value: "DEMO0000FH01" },
      { attribute_id: "a", value: { record_id: "party" } },
    ];
    const named = (id: string) => (id === "party" ? "Ferncliff Housing Alliance" : null);
    expect(recordDisplayName(values, 12, named)).toBe("Ferncliff Housing Alliance");
    expect(recordDisplayName(values, 12)).toBe("Case 12");
  });
});
