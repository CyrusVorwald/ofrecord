import { describe, expect, it } from "vitest";
import { extend, nonePicked, pickAll, pickOnly, prune, rangeOf, toggle } from "./selection";

const order = ["a", "b", "c", "d", "e"];
const ids = (picked: { ids: ReadonlySet<string> }) => [...picked.ids].sort();

describe("selecting rows", () => {
  it("toggles a row in and out, and makes it the anchor", () => {
    const one = toggle(nonePicked, "b");
    expect(ids(one)).toEqual(["b"]);
    expect(one.anchor).toBe("b");
    const two = toggle(one, "d");
    expect(ids(two)).toEqual(["b", "d"]);
    expect(ids(toggle(two, "b"))).toEqual(["d"]);
  });

  it("extends from the cursor's row when nothing is anchored, both rows selected", () => {
    const picked = extend(nonePicked, order, "b", "c");
    expect(ids(picked)).toEqual(["b", "c"]);
    expect(picked.anchor).toBe("b");
  });

  it("moves a range's far end and shrinks it again, as Shift with J then K does", () => {
    let picked = extend(nonePicked, order, "b", "c");
    picked = extend(picked, order, "c", "d");
    expect(ids(picked)).toEqual(["b", "c", "d"]);
    picked = extend(picked, order, "d", "c");
    expect(ids(picked)).toEqual(["b", "c"]);
    // Past the anchor the range turns over it.
    picked = extend(picked, order, "c", "a");
    expect(ids(picked)).toEqual(["a", "b"]);
  });

  it("adds a range to the rows selected before it, and never takes them away", () => {
    let picked = toggle(nonePicked, "a");
    picked = toggle(picked, "d");
    picked = extend(picked, order, "d", "e");
    expect(ids(picked)).toEqual(["a", "d", "e"]);
    picked = extend(picked, order, "e", "d");
    expect(ids(picked)).toEqual(["a", "d"]);
  });

  it("selects every loaded row, and only the rows named", () => {
    expect(ids(pickAll(order))).toEqual(order);
    expect(ids(pickOnly(["c", "e"]))).toEqual(["c", "e"]);
  });

  it("lets go of the rows that leave the list, and of an anchor that left", () => {
    const picked = extend(toggle(nonePicked, "e"), order, "e", "c");
    const pruned = prune(picked, ["a", "b", "d", "e"]);
    expect(ids(pruned)).toEqual(["d", "e"]);
    expect(pruned.anchor).toBe("e");
    expect(prune(pruned, ["a", "b", "d"]).anchor).toBeUndefined();
  });

  it("keeps the same selection when every row is still there", () => {
    const picked = toggle(nonePicked, "b");
    expect(prune(picked, order)).toBe(picked);
  });

  it("finds a range in either direction, and none for a row not in the list", () => {
    expect(rangeOf(order, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeOf(order, "b", "z")).toEqual([]);
  });
});
