import { describe, expect, it } from "vitest";
import { builtinViewIds, parseViewKey, viewKeyOf } from "./view-keys.ts";

const id = "0190a000-0000-7000-8000-0000000000a1";

describe("view keys", () => {
  it("reads back each form it builds", () => {
    expect(parseViewKey(viewKeyOf("view", id))).toEqual({ kind: "view", id });
    expect(parseViewKey(viewKeyOf("records", id))).toEqual({ kind: "records", id });
    for (const name of builtinViewIds)
      expect(parseViewKey(viewKeyOf("builtin", name))).toEqual({ kind: "builtin", id: name });
    expect(viewKeyOf("builtin", "active")).toBe("builtin:active");
    expect(viewKeyOf("view", id)).toBe(`view:${id}`);
  });

  it("reads no key outside the three forms", () => {
    for (const key of ["builtin:nonsense", "view:not-an-id", "records:", `project:${id}`, id, ""])
      expect(parseViewKey(key)).toBeUndefined();
  });
});
