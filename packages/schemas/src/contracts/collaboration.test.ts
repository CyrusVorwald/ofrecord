import { describe, expect, it } from "vitest";
import { resetViewPreference, setViewPreference, ViewPreferenceRow } from "./collaboration.ts";

const project_id = "0190a000-0000-7000-8000-000000000001";
const id = "0190a000-0000-7000-8000-0000000000a1";

describe("a list's view key", () => {
  it("a builtin key for a list that does not exist is refused", () => {
    for (const contract of [setViewPreference, resetViewPreference]) {
      const read = (view_key: string) => contract.input.safeParse({ project_id, view_key }).success;
      expect(read("builtin:nonsense")).toBe(false);
      expect(read("builtin:active")).toBe(true);
      expect(read("builtin:delivery-failed")).toBe(true);
      expect(read(`view:${id}`)).toBe(true);
      expect(read(`records:${id}`)).toBe(true);
    }
  });
});

// A view key a read answers is the key a request takes (schemas D-5).
describe("a view key an answer carries", () => {
  it("is typed by the view key's pattern", () => {
    for (const shape of [ViewPreferenceRow.shape, resetViewPreference.output.shape]) {
      expect(shape.view_key.safeParse("nope").success).toBe(false);
      expect(shape.view_key.safeParse(`view:${id}`).success).toBe(true);
    }
  });
});
