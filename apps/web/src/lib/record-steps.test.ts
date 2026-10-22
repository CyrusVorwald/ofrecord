import { describe, expect, it } from "vitest";
import { readsOnTo, stepOf } from "./record-steps";

describe("stepOf", () => {
  const ids = ["a", "b", "c"];

  it("places a record among the rows read, with the rows either side", () => {
    expect(stepOf(ids, "b", 3)).toEqual({
      position: 2,
      total: 3,
      previous: "a",
      next: "c",
      more: false,
    });
  });

  it("has no previous for the first and no next for the last of the whole list", () => {
    expect(stepOf(ids, "a", 3)).toMatchObject({ previous: undefined, next: "b" });
    expect(stepOf(ids, "c", 3)).toMatchObject({ next: undefined, more: false });
  });

  it("knows more follow the last row read when the list counts more", () => {
    expect(stepOf(ids, "c", 120)).toMatchObject({
      position: 3,
      total: 120,
      next: undefined,
      more: true,
    });
  });

  it("counts the rows read where the server gave no count, never fewer", () => {
    expect(stepOf(ids, "b", null)).toMatchObject({ total: 3 });
    expect(stepOf(ids, "b", 1)).toMatchObject({ total: 3 });
  });

  it("is none for a record the list no longer holds", () => {
    expect(stepOf(ids, "z", 3)).toBeUndefined();
  });
});

describe("readsOnTo", () => {
  it("reads on while the record's place is past the rows read and more follow", () => {
    expect(readsOnTo(50, 72, true)).toBe(true);
    expect(readsOnTo(100, 72, true)).toBe(false);
    expect(readsOnTo(50, 72, false)).toBe(false);
    expect(readsOnTo(50, undefined, true)).toBe(false);
  });
});
