import { describe, expect, it } from "vitest";
import { byCodeUnit } from "./order.ts";

describe("byCodeUnit", () => {
  it("orders by code unit, never by locale: capitals first, and _ after - and digits", () => {
    expect(["b", "a", "B", "a"].sort(byCodeUnit)).toEqual(["B", "a", "a", "b"]);
    expect(["a_b", "a2", "a-b"].sort(byCodeUnit)).toEqual(["a-b", "a2", "a_b"]);
    expect(byCodeUnit("a", "a")).toBe(0);
  });
});
