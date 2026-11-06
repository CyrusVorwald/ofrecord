import { describe, expect, it } from "vitest";
import { byName } from "./order";

describe("names in the order a person reads them", () => {
  it("ignores case and counts a number in a name as a number", () => {
    expect(["Zed", "adam"].sort(byName)).toEqual(["adam", "Zed"]);
    expect(["Item 10", "Item 2"].sort(byName)).toEqual(["Item 2", "Item 10"]);
  });

  it("orders names a reader takes as equal by code unit, so the order is total", () => {
    expect(["b", "B"].sort(byName)).toEqual(["B", "b"]);
    expect(["B", "b"].sort(byName)).toEqual(["B", "b"]);
  });
});
