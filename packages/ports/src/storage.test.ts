import { describe, expect, it } from "vitest";
import { isStorageKey } from "./storage.ts";

describe("storage keys", () => {
  it("accepts the minted shape and refuses traversal", () => {
    for (const key of ["a", "org/file", "0193-abc/0193-def", "a.b/c_d-e", "x/y/z"]) {
      expect(isStorageKey(key), key).toBe(true);
    }
    for (const key of [
      "",
      "/a",
      "a/",
      "a//b",
      "..",
      "a/..",
      "../a",
      ".",
      "a/./b",
      ".hidden",
      "a b",
      "a\\b",
      "a?b",
    ]) {
      expect(isStorageKey(key), key).toBe(false);
    }
  });
});
